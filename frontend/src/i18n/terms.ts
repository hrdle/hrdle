/**
 * One name per thing, on every screen: the app (ja.json, en.json), the
 * server's own text (backend/src/i18n/index.ts, the glasses widget included)
 * and the glasses app (glasses/src/i18n.ts).
 *
 * English terms are deliberate in the Japanese UI as well: the onboarding's
 * first step says so. Which language a term takes follows the mock.
 *
 * `avoid` lists the other names the same thing has gone by. `terms.test.ts`
 * fails when one of them appears again in user-facing text. The API and the
 * code keep Rex's own words (`block`, `window`), which never reach a screen.
 */
/**
 * A word standing as a state's label - at the start or after a separator,
 * followed by a count, a separator or the end - rather than inside a sentence.
 * "作業中 {{count}}" and "Waiting" are labels; "まだ作業中です" is prose.
 */
const label = (word: string) =>
	new RegExp(`(^|[\\s/·:：、（(「])(${word})(?=\\s*(\\{\\{|\\d|$|[·/:）)」。]))`);

export interface Term {
	concept: string;
	ja: string;
	en: string;
	avoid: { ja: RegExp[]; en: RegExp[] };
}

export const TERMS: Term[] = [
	{
		concept: "An agent waiting on a person's answer",
		ja: "Needs you",
		en: "Needs you",
		avoid: {
			ja: [/対応待ち/, /あなた待ち/, /質問待ち/, /返事待ち/, /返答待ち/, /応答待ち/, /入力待ち/],
			en: [/Waiting on you/i, /Waiting for input/i, label("Waiting|Waiting on you|Needs input")],
		},
	},
	{
		concept: "An agent that finished and has not been looked at",
		ja: "Done · unseen",
		en: "Done · unseen",
		avoid: { ja: [/未確認/, /未読/], en: [label("Unseen|Unread"), /(?<!Done · )\b(unseen|unread)\b(?=\s*(\{\{|\d|$))/] },
	},
	{
		concept: "An agent at work",
		ja: "Working",
		en: "Working",
		avoid: { ja: [/動作中/, label("作業中|処理中|実行中")], en: [label("Busy|Running|Processing|working")] },
	},
	{
		concept: "An agent with nothing to do",
		ja: "Idle",
		en: "Idle",
		avoid: { ja: [label("待機中?|アイドル")], en: [label("idle")] },
	},
	{
		concept: "One terminal inside a session (Rex's block)",
		ja: "ペイン",
		en: "Pane",
		avoid: { ja: [/ブロック/, /この画面を閉じる/, /\d+画面/, /{{count}}画面/], en: [/\bblocks?\b/i] },
	},
	{
		concept: "Another Hrdle install this one reaches (a peer)",
		ja: "サーバー",
		en: "Server",
		avoid: { ja: [/サーバ(?!ー)/, /ピア/], en: [/\bpeers?\b/i] },
	},
	{
		concept: "The one session kept first, that answers for the rest",
		ja: "Main",
		en: "Main",
		avoid: { ja: [/メイン/], en: [/\b[Tt]he main\b/] },
	},
	{
		concept: "An ellipsis",
		ja: "…",
		en: "…",
		// After a word, not code: `{"text": ...}` in a spec is an example.
		avoid: { ja: [/(?<![\s.])\.\.\./], en: [/(?<![\s.])\.\.\./] },
	},
];

/** The four states an agent's lamp shows, in the board's order. */
export const STATE_NAMES = ["Needs you", "Done · unseen", "Working", "Idle"] as const;
