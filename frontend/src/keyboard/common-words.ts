/**
 * What is typed between the words of the dictionaries, for guessing the next
 * key alone: nothing here is offered as a candidate. Most used first.
 */

/** Particles and endings, which the kana dictionary leaves out. */
export const KANA_ENDINGS =
	"の に は を 、 が 。 て で と た も か な から ます です ない して する した ました ください こと いる まで れる ある ている という ません って だ ので よう しない っ られる されて できます でした これ それ この その ここ なら けど だけ など より さい ね よ してください のは には では とき ため もの たら れば しています されました せん ましょう ですか ますか".split(
		" ",
	);

/** English as written to a coding agent and in a shell. */
export const ENGLISH =
	"the to a and of in is it for that this on you with be not are as can do if from or an at will we have but use all when make add file so test how what run should by no was one which need new them there code change more please then error now just like into its only get want set also look line fix work first same each other build name time list page show check where any does using see text without after data read has their out up here some key sure than way why before back open number still most update instead between branch type write keep value every sessions find problem two start through command commit help issue function let us different over they case take right default output version user could would don remove main call state message side again while these those server were part try app image button done think good move last delete left push long next string merge return project screen because about go know tell been order review release pull request server client install create directory folder path config script node python docker status log diff git npm bun ls cd cat grep echo sudo ssh".split(
		" ",
	);
