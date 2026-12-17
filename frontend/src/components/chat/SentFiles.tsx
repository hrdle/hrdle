import { FileText, FileX, Play, RotateCw, TriangleAlert } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { getAuthToken } from "../../services/api";
import { rawFileUrl, requestOpenFile } from "../../utils/codex-sandbox-links";
import { type FileProbe, mediaUrl, probeFile } from "../../utils/file-probe";
import { formatFileSize } from "../../utils/format";
import type { SentFile } from "../../utils/sent-files";
import { zoomHandlers } from "../../utils/zoom-handlers";
import { getFileName, isAudioFile, isImageFile, isVideoFile } from "../files/file-types";

/**
 * Tells the list to keep the row of a tool call rendered once its media has
 * been started: the list drops rows far off screen, and a dropped player stops
 * and forgets where it was.
 */
export const KeepMountedContext = createContext<(callId: string) => void>(() => {});

/** The call's id in the URL: the agent writes the same path again for the next
 *  version, and the browser would answer with the bytes it holds for the last. */
function sentFileUrl(path: string, peerId: string | undefined, callId: string): string {
	return `${rawFileUrl(path, peerId)}&v=${encodeURIComponent(callId)}`;
}

/** A found file is remembered, so a row scrolled back to does not ask again. */
const found = new Map<string, FileProbe>();

function useFileProbe(url: string): { probe: FileProbe | null; recheck: () => Promise<FileProbe> } {
	const [probe, setProbe] = useState<FileProbe | null>(() => found.get(url) ?? null);
	const mounted = useRef(true);
	const recheck = useCallback(async () => {
		const next = await probeFile(url);
		if (next.state === "ready") found.set(url, next);
		else found.delete(url);
		if (mounted.current) setProbe(next);
		return next;
	}, [url]);
	useEffect(() => {
		mounted.current = true;
		if (!found.has(url)) void recheck();
		return () => {
			mounted.current = false;
		};
	}, [url, recheck]);
	return { probe, recheck };
}

interface FileProps {
	path: string;
	peerId: string | undefined;
	callId: string;
}

const META = "text-[length:var(--cv-fs-meta,12px)]";
const FRAME = "overflow-hidden rounded-lg border border-cv-border bg-cv-surface";

/** What a frame holds instead of its picture, at the size the picture has. */
function FrameNotice({
	name,
	text,
	icon,
	onClick,
}: {
	name: string;
	text: string;
	icon: ReactNode;
	onClick?: () => void;
}) {
	const body = (
		<>
			{icon}
			<span className="line-clamp-2 max-w-full [overflow-wrap:anywhere] text-cv-text-secondary">{name}</span>
			<span>{text}</span>
		</>
	);
	const layout = `flex h-full w-full flex-col items-center justify-center gap-1 px-3 text-center text-cv-text-muted ${META}`;
	return onClick ? (
		<button type="button" onClick={onClick} className={`${layout} hover:bg-cv-surface-hover`}>
			{body}
		</button>
	) : (
		<div className={layout}>{body}</div>
	);
}

/** The notice for a file that cannot be shown, or null when it can. */
function useProblem(
	{ path, peerId }: FileProps,
	probe: FileProbe | null,
	broken: boolean,
	retry: () => void,
): ReactNode {
	const { t } = useTranslation();
	const name = getFileName(path);
	if (probe?.state === "missing") {
		return <FrameNotice name={name} text={t("conversation.sentFileMissing")} icon={<FileX className="h-5 w-5" />} />;
	}
	if (probe?.state === "unreachable") {
		return (
			<FrameNotice
				name={name}
				text={t("conversation.sentFileUnreachable")}
				icon={<RotateCw className="h-5 w-5" />}
				onClick={retry}
			/>
		);
	}
	if (broken) {
		return (
			<FrameNotice
				name={name}
				text={t("conversation.sentFileUnplayable")}
				icon={<FileText className="h-5 w-5" />}
				onClick={() => requestOpenFile(path, peerId)}
			/>
		);
	}
	return null;
}

function SentImage(props: FileProps) {
	const { path, peerId, callId } = props;
	const url = sentFileUrl(path, peerId, callId);
	const { probe, recheck } = useFileProbe(url);
	const [src, setSrc] = useState<string | null>(null);
	const [broken, setBroken] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const ready = probe?.state === "ready";

	// biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again after a failure
	useEffect(() => {
		if (!ready) return;
		let live = true;
		void mediaUrl(url, !!getAuthToken()).then((next) => {
			if (!live) return;
			setSrc(next);
			setBroken(next === null);
		});
		return () => {
			live = false;
		};
	}, [url, ready, attempt]);

	const problem = useProblem(props, probe, broken, () => {
		setBroken(false);
		setAttempt((n) => n + 1);
		void recheck();
	});
	return (
		// The height is the frame's and not the picture's, so nothing below it
		// moves when the bytes arrive.
		<div className={`h-60 ${src && !problem ? "" : FRAME}`} data-testid="sent-image">
			{problem ??
				(src && (
					<img
						src={src}
						alt={getFileName(path)}
						{...zoomHandlers(src)}
						onError={() => {
							setBroken(true);
							void recheck();
						}}
						className="max-h-full max-w-full cursor-zoom-in rounded-lg border border-cv-border object-contain"
						draggable={false}
					/>
				))}
		</div>
	);
}

/**
 * Starting a video or a sound: no element, so not one byte of it, until the
 * tap. A player that breaks off part way goes back to the button and takes up
 * where it was on the next tap; one that never started cannot be played here.
 */
function usePlayer({ path, peerId, callId }: FileProps) {
	const url = sentFileUrl(path, peerId, callId);
	const { probe, recheck } = useFileProbe(url);
	const keepMounted = useContext(KeepMountedContext);
	const [src, setSrc] = useState<string | null>(null);
	const [starting, setStarting] = useState(false);
	const [broken, setBroken] = useState(false);
	const resumeAt = useRef(0);
	const began = useRef(false);

	const start = async () => {
		keepMounted(callId);
		const token = getAuthToken();
		// Without a login the element is made inside the tap itself, which is
		// what lets every browser start it with its sound on.
		if (!token) {
			setSrc(url);
			return;
		}
		setStarting(true);
		const next = await mediaUrl(url, true);
		setStarting(false);
		if (next) setSrc(next);
		else void recheck();
	};

	return {
		probe,
		retry: () => {
			setBroken(false);
			void recheck();
		},
		src,
		starting,
		broken,
		start,
		mediaProps: {
			controls: true,
			autoPlay: true,
			onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
				began.current = true;
				if (resumeAt.current > 0) e.currentTarget.currentTime = resumeAt.current;
			},
			onError: (e: React.SyntheticEvent<HTMLMediaElement>) => {
				resumeAt.current = e.currentTarget.currentTime || resumeAt.current;
				setBroken(!began.current);
				setSrc(null);
				void recheck();
			},
		},
	};
}

const WIDE = 16 / 9;

function SentVideo(props: FileProps) {
	const { t } = useTranslation();
	const player = usePlayer(props);
	const { probe, src } = player;
	const [ratio, setRatio] = useState(WIDE);
	const problem = useProblem(props, probe, player.broken, player.retry);
	const name = getFileName(props.path);
	return (
		// Only a video taller than the frame changes it, downwards and after the
		// tap that started it.
		<div
			className={`max-h-[28rem] w-full max-w-xl ${FRAME}`}
			style={{ aspectRatio: ratio }}
			data-testid="sent-video"
		>
			{problem ??
				(src ? (
					<video
						{...player.mediaProps}
						onLoadedMetadata={(e) => {
							player.mediaProps.onLoadedMetadata(e);
							const { videoWidth, videoHeight } = e.currentTarget;
							if (videoWidth > 0 && videoHeight > 0) setRatio(Math.min(WIDE, videoWidth / videoHeight));
						}}
						playsInline
						src={src}
						className="h-full w-full object-contain"
					/>
				) : (
					<button
						type="button"
						onClick={() => void player.start()}
						disabled={probe?.state !== "ready" || player.starting}
						aria-label={t("conversation.sentFilePlay", { name })}
						className={`flex h-full w-full flex-col items-center justify-center gap-2 px-3 text-cv-text-muted transition-colors hover:bg-cv-surface-hover ${META}`}
					>
						<span
							className={`flex h-14 w-14 items-center justify-center rounded-full bg-cv-accent text-white ${
								probe?.state === "ready" && !player.starting ? "" : "opacity-40"
							}`}
						>
							<Play className="ml-0.5 h-6 w-6 fill-current" />
						</span>
						<FileLabel name={name} probe={probe} />
					</button>
				))}
		</div>
	);
}

function FileLabel({ name, probe }: { name: string; probe: FileProbe | null }) {
	const size = probe?.state === "ready" ? formatFileSize(probe.size) : "";
	return (
		<span className="flex max-w-full items-baseline gap-2">
			<span className="min-w-0 truncate text-cv-text-secondary">{name}</span>
			{size && <span className="shrink-0">{size}</span>}
		</span>
	);
}

function SentAudio(props: FileProps) {
	const { t } = useTranslation();
	const player = usePlayer(props);
	const { probe, src } = player;
	const problem = useProblem(props, probe, player.broken, player.retry);
	const name = getFileName(props.path);
	return (
		<div className={`h-24 w-full max-w-xl ${FRAME}`} data-testid="sent-audio">
			{problem ?? (
				<div className={`flex h-full flex-col justify-center gap-1.5 px-3 text-cv-text-muted ${META}`}>
					<FileLabel name={name} probe={probe} />
					{src ? (
						<audio {...player.mediaProps} src={src} className="h-11 w-full" />
					) : (
						<button
							type="button"
							onClick={() => void player.start()}
							disabled={probe?.state !== "ready" || player.starting}
							aria-label={t("conversation.sentFilePlay", { name })}
							className="flex h-11 w-11 items-center justify-center rounded-full bg-cv-accent text-white disabled:opacity-40"
						>
							<Play className="ml-0.5 h-5 w-5 fill-current" />
						</button>
					)}
				</div>
			)}
		</div>
	);
}

/** Any other file, opened in the file viewer. Also one that was not delivered:
 *  it is still on the agent's machine, and the row says it never left it. */
function SentFileRow({ path, peerId, callId, delivered }: FileProps & { delivered: boolean }) {
	const { t } = useTranslation();
	const { probe, recheck } = useFileProbe(sentFileUrl(path, peerId, callId));
	const name = getFileName(path);
	const state = probe?.state;
	const missing = state === "missing";
	const Icon = missing ? FileX : delivered ? FileText : TriangleAlert;
	const detail = missing
		? t("conversation.sentFileMissing")
		: state === "unreachable"
			? t("conversation.sentFileUnreachable")
			: formatFileSize(state === "ready" ? (probe as { size: number | null }).size : null);
	return (
		<button
			type="button"
			onClick={() => (state === "unreachable" ? void recheck() : requestOpenFile(path, peerId))}
			disabled={missing}
			aria-label={missing ? undefined : t("conversation.sentFileOpen", { name })}
			className={`flex h-14 w-full max-w-xl items-center gap-2.5 px-3 text-left transition-colors enabled:hover:bg-cv-surface-hover ${FRAME} ${META}`}
			data-testid="sent-file"
		>
			<Icon
				className={`h-5 w-5 shrink-0 ${delivered ? "text-cv-text-muted" : "text-red-400 light:text-red-700"}`}
			/>
			<span className="min-w-0 flex-1">
				<span className={`block truncate ${missing ? "text-cv-text-muted" : "text-cv-text"}`}>{name}</span>
				<span className="block truncate text-cv-text-muted">
					{!delivered && (
						<span className="text-red-400 light:text-red-700">
							{t("conversation.sentFileNotDelivered")}
							{detail && " · "}
						</span>
					)}
					{detail || (delivered ? "\u00A0" : "")}
				</span>
			</span>
		</button>
	);
}

/** The files one `SendUserFile` call handed over, shown whether or not its card is open. */
export function SentFiles({
	files,
	caption,
	callId,
	peerId,
}: {
	files: SentFile[];
	/** Drawn by the caller, which owns the conversation's Markdown. */
	caption: ReactNode;
	callId: string;
	peerId: string | undefined;
}) {
	const { t } = useTranslation();
	const pictures = files.filter((f) => f.delivered && isImageFile(f.path)).length;
	return (
		<div className="space-y-2 border-t border-cv-border px-3 py-2.5" data-testid="sent-files">
			{files.every((f) => !f.delivered) && (
				<div className={`flex items-center gap-1.5 text-red-400 light:text-red-700 ${META}`}>
					<TriangleAlert className="h-3.5 w-3.5 shrink-0" />
					{t("conversation.sentFilesNotDelivered")}
				</div>
			)}
			{caption}
			<div className="grid grid-cols-2 gap-2">
				{files.map(({ path, delivered }, i) => {
					const file = { path, peerId, callId };
					const image = delivered && isImageFile(path);
					return (
						// biome-ignore lint/suspicious/noArrayIndexKey: one file can be sent twice in a call, and the list never reorders
						<div key={`${i}:${path}`} className={image && pictures > 1 ? "min-w-0" : "col-span-2 min-w-0"}>
							{image ? (
								<SentImage {...file} />
							) : delivered && isAudioFile(path) ? (
								<SentAudio {...file} />
							) : delivered && isVideoFile(path) ? (
								<SentVideo {...file} />
							) : (
								<SentFileRow {...file} delivered={delivered} />
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}
