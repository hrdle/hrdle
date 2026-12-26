"""Lets Mozc be built for a page without threads: what would run on one runs at once.

usage: patch.py <mozc/src>
"""

import sys
from pathlib import Path

root = Path(sys.argv[1])


def patch(name: str, changes: list[tuple[str, str]]) -> None:
    path = root / name
    text = path.read_text()
    for old, new in changes:
        if old not in text:
            continue
        assert text.count(old) == 1, (name, old)
        text = text.replace(old, new)
    path.write_text(text)


patch(
    "base/thread.h",
    [
        ('#error "Please build with -pthreads for thread."', "#define MOZC_WEB_NO_THREADS 1"),
        ("#include <thread>  //", "#include <functional>\n#include <thread>  //"),
        (
            "      : thread_(std::forward<Function>(f), std::forward<Args>(args)...) {}\n\n",
            """#ifdef MOZC_WEB_NO_THREADS
  {
    std::invoke(std::forward<Function>(f), std::forward<Args>(args)...);
  }
#else
      : thread_(std::forward<Function>(f), std::forward<Args>(args)...) {}
#endif

""",
        ),
    ],
)
# The branch for wasm lacks its semicolon.
patch(
    "data_manager/data_manager.cc",
    [('kDataSetMagicNumber = "\\xEFMOZC\\r\\n"\n', 'kDataSetMagicNumber = "\\xEFMOZC\\r\\n";\n')],
)
# A page's is the open-source edition: this has Google's own defines for it.
patch(
    "BUILD.bazel",
    [
        (
            '''        wasm = [
            "GOOGLE_JAPANESE_INPUT_BUILD",''',
            '''        wasm = [
            "MOZC_BUILD",''',
        )
    ],
)
