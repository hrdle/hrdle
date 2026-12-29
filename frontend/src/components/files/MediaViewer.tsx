import { Download, RotateCw, TriangleAlert } from "lucide-react";
import { type SyntheticEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAuthToken } from "../../services/api";
import { mediaUrl, probeFile } from "../../utils/file-probe";
import { Button } from "../ui/Button";
import { getFileName, isVideoFile } from "./file-types";

type Problem = "unreachable" | "unplayable";

interface MediaViewerProps {
	path: string;
	size?: number;
	/** The file's raw URL, which the element reads in ranges as it plays. */
	url: string;
	onDownload?: () => void;
}

/** Mount it with the URL as its key: its state belongs to one file. */
export function MediaViewer({ path, size, url, onDownload }: MediaViewerProps) {
	const { t } = useTranslation();
	const [src, setSrc] = useState<string | null>(null);
	const [problem, setProblem] = useState<Problem | null>(null);
	const [attempt, setAttempt] = useState(0);
	const resumeAt = useRef(0);
	const mounted = useRef(true);

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again after a failure
	useEffect(() => {
		let live = true;
		void mediaUrl(url, !!getAuthToken()).then((next) => {
			if (!live) return;
			setSrc(next);
			if (!next) setProblem("unreachable");
		});
		return () => {
			live = false;
		};
	}, [url, attempt]);

	const mediaProps = {
		controls: true,
		preload: "metadata",
		src: src ?? undefined,
		onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
			if (resumeAt.current > 0) e.currentTarget.currentTime = resumeAt.current;
		},
		onError: async (e: SyntheticEvent<HTMLMediaElement>) => {
			resumeAt.current = e.currentTarget.currentTime || resumeAt.current;
			// The element reports a lost connection and a format it cannot read
			// with the same code, so the file itself is asked for.
			const probe = await probeFile(url);
			if (!mounted.current) return;
			setSrc(null);
			setProblem(probe.state === "ready" ? "unplayable" : "unreachable");
		},
	} as const;

	const retry = () => {
		setProblem(null);
		setAttempt((n) => n + 1);
	};

	return (
		<div className="flex flex-col h-full bg-th-bg">
			<div className="flex-1 flex items-center justify-center overflow-hidden p-2">
				{problem ? (
					<div role="alert" className="flex flex-col items-center gap-3 p-6 text-center text-sm text-th-text-secondary">
						<TriangleAlert className="w-8 h-8 text-th-text-muted" strokeWidth={1.5} />
						<div>{t(problem === "unplayable" ? "files.mediaUnplayable" : "files.mediaUnreachable")}</div>
						<div className="flex flex-wrap justify-center gap-2">
							<Button onClick={retry} icon={<RotateCw className="w-4 h-4" />}>
								{t("files.mediaRetry")}
							</Button>
							{onDownload && (
								<Button onClick={onDownload} icon={<Download className="w-4 h-4" />}>
									{t("files.download")}
								</Button>
							)}
						</div>
					</div>
				) : isVideoFile(path) ? (
					// biome-ignore lint/a11y/useMediaCaption: arbitrary user files; no caption track available
					<video {...mediaProps} playsInline className="w-full h-full object-contain rounded" />
				) : (
					// biome-ignore lint/a11y/useMediaCaption: arbitrary user files; no caption track available
					<audio {...mediaProps} className="w-full max-w-md" />
				)}
			</div>
			<div className="px-3 py-1.5 text-xs text-th-text-muted text-center border-t border-th-border">
				{getFileName(path)} • {size ? `${(size / 1024 / 1024).toFixed(1)} MB` : ""}
			</div>
		</div>
	);
}
