import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";

/**
 * The remark plugins every markdown surface renders with.
 *
 * CommonMark decides whether `**` can close by the characters on either side,
 * and treats full-width punctuation like ASCII punctuation: `**「見出し」**を`
 * has `」` before the closer and `を` after it, so the closer is refused and the
 * asterisks show as text. Japanese puts no space after a bold phrase, so this
 * happens in ordinary agent replies. `remark-cjk-friendly` relaxes the rule for
 * CJK neighbours only.
 */
export const markdownPlugins = [remarkGfm, remarkCjkFriendly];
