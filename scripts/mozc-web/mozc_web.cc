// Mozc's converter for a page: a reading in, its clauses with their candidates
// out as JSON. What it learns lives in memory; the page keeps the words and
// teaches them again when it opens.

#include <emscripten/emscripten.h>

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "absl/strings/str_cat.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "composer/composer.h"
#include "composer/table.h"
#include "config/config_handler.h"
#include "converter/converter_interface.h"
#include "converter/segments.h"
#include "data_manager/data_manager.h"
#include "engine/engine.h"
#include "protocol/commands.pb.h"
#include "protocol/config.pb.h"
#include "request/conversion_request.h"

namespace {

using ::mozc::ConversionRequest;
using ::mozc::ConversionRequestBuilder;
using ::mozc::Segment;
using ::mozc::Segments;

constexpr int kMostCandidates = 40;

struct State {
  std::unique_ptr<mozc::Engine> engine;
  mozc::commands::Request request;
  mozc::config::Config config = mozc::config::ConfigHandler::DefaultConfig();
  std::string answer;
};

State& Get() {
  static State* state = new State();
  return *state;
}

std::string Quoted(absl::string_view text) {
  std::string out = "\"";
  for (const char c : text) {
    if (c == '"' || c == '\\') {
      out += '\\';
      out += c;
    } else if (static_cast<unsigned char>(c) >= 0x20) {
      out += c;
    }
  }
  return out + "\"";
}

struct Conversion {
  mozc::composer::Composer composer;
  mozc::commands::Context context;
  // Points into the ones above, and cannot be assigned.
  std::unique_ptr<const ConversionRequest> request;
  Segments segments;
};

std::unique_ptr<Conversion> Convert(const char* reading, const uint8_t* lengths,
                                    int count, const char* before) {
  State& state = Get();
  auto made = std::make_unique<Conversion>(Conversion{
      mozc::composer::Composer(mozc::composer::Table::GetSharedDefaultTable(),
                               state.request, state.config)});
  made->composer.SetPreeditTextForTestOnly(reading);
  made->context.set_preceding_text(before);
  ConversionRequest::Options options = {
      .request_type = ConversionRequest::CONVERSION,
      .max_conversion_candidates_size = 200,
  };
  made->request.reset(new ConversionRequest(
                  ConversionRequestBuilder()
                      .SetComposer(made->composer)
                      .SetRequestView(state.request)
                      .SetContextView(made->context)
                      .SetConfigView(state.config)
                      .SetOptions(std::move(options))
                      .Build()));
  const auto converter = state.engine->GetConverter();
  if (*before != '\0' &&
      !converter->ReconstructHistory(&made->segments, before)) {
    made->segments.Clear();
  }
  if (!converter->StartConversion(*made->request, &made->segments)) {
    return nullptr;
  }
  // Only where they differ: clauses said to be resized are learned for this
  // reading alone, not for the words in them.
  const auto fits = [&] {
    if (made->segments.conversion_segments_size() != count) return false;
    for (int i = 0; i < count; ++i) {
      if (made->segments.conversion_segment(i).key_len() != lengths[i]) {
        return false;
      }
    }
    return true;
  };
  if (count > 0 && !fits() &&
      (!converter->ResizeSegments(&made->segments, *made->request, 0,
                                  absl::MakeConstSpan(lengths, count)) ||
       !fits())) {
    return nullptr;
  }
  return made;
}

}  // namespace

extern "C" {

// `data` stays the converter's, and starts at a multiple of 64.
EMSCRIPTEN_KEEPALIVE int mozc_web_open(const char* data, int size) {
  auto manager =
      mozc::DataManager::CreateFromArray(absl::string_view(data, size));
  if (!manager.ok()) return 1;
  auto engine = mozc::Engine::CreateEngine(*std::move(manager));
  if (!engine.ok()) return 2;
  Get().engine = *std::move(engine);
  return 0;
}

EMSCRIPTEN_KEEPALIVE char* mozc_web_alloc(int size) {
  return static_cast<char*>(std::aligned_alloc(64, (size + 63) / 64 * 64));
}

// [[reading, candidate...]...], or "" where it did not convert.
EMSCRIPTEN_KEEPALIVE const char* mozc_web_convert(const char* reading,
                                                  const uint8_t* lengths,
                                                  int count,
                                                  const char* before) {
  std::string& out = Get().answer;
  out.clear();
  const auto made = Convert(reading, lengths, count, before);
  if (!made) return out.c_str();
  out = "[";
  for (const Segment& segment : made->segments.conversion_segments()) {
    absl::StrAppend(&out, out.size() > 1 ? "," : "", "[",
                    Quoted(segment.key()));
    const int n = std::min<int>(segment.candidates_size(), kMostCandidates);
    for (int i = 0; i < n; ++i) {
      absl::StrAppend(&out, ",", Quoted(segment.candidate(i).value));
    }
    out += "]";
  }
  out += "]";
  return out.c_str();
}

// `texts` are one a clause, a newline between them. 1 when it was learned.
EMSCRIPTEN_KEEPALIVE int mozc_web_learn(const char* reading,
                                        const uint8_t* lengths, int count,
                                        const char* texts, const char* before) {
  const auto made = Convert(reading, lengths, count, before);
  if (!made || made->segments.conversion_segments_size() != count) return 0;
  const auto converter = Get().engine->GetConverter();
  absl::string_view rest = texts;
  for (int s = 0; s < count; ++s) {
    const size_t end = std::min(rest.find('\n'), rest.size());
    const absl::string_view text = rest.substr(0, end);
    rest.remove_prefix(std::min(end + 1, rest.size()));
    const Segment& segment = made->segments.conversion_segment(s);
    int at = -1;
    for (int i = 0; i < static_cast<int>(segment.candidates_size()); ++i) {
      if (segment.candidate(i).value == text) {
        at = i;
        break;
      }
    }
    if (at < 0 || !converter->CommitSegmentValue(&made->segments, s, at)) {
      return 0;
    }
  }
  converter->FinishConversion(*made->request, &made->segments);
  return 1;
}

}  // extern "C"
