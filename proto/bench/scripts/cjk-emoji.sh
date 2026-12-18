#!/usr/bin/env bash
# Mixed-width text: CJK, emoji (incl. ZWJ, flags, skin tones), colors, for ~12s.
words=("日本語の表示テスト" "絵文字🎉🚀✨" "家族👨‍👩‍👧‍👦" "国旗🇯🇵🇺🇸" "肌色👍🏽" "全角ＡＢＣ１２３" "半角ｶﾀｶﾅ" "罫線┌─┐│└┘" "中文测试" "한국어" "Ünïcödé" "ascii text")
for i in $(seq 1 240); do
  c=$((31 + i % 7))
  printf '\033[%dm%04d\033[0m ' "$c" "$i"
  for j in 0 1 2 3; do printf '%s ' "${words[$(((i + j * 5) % ${#words[@]}))]}"; done
  printf '\033[1m太字\033[0m \033[4m下線\033[0m\n'
  sleep 0.05
done
