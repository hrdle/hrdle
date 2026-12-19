import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../utils/clipboard";
import { LINK_MENU_EVENT } from "../utils/link-menu";
import { Button } from "./ui/Button";
import { MenuItem } from "./ui/MenuItem";
import { Sheet } from "./ui/Sheet";

export function LinkMenu() {
	const { t } = useTranslation();
	const [url, setUrl] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		const onRequest = (e: Event) => {
			setCopied(false);
			setUrl((e as CustomEvent<string>).detail);
		};
		window.addEventListener(LINK_MENU_EVENT, onRequest);
		return () => window.removeEventListener(LINK_MENU_EVENT, onRequest);
	}, []);

	if (!url) return null;
	const close = () => setUrl(null);
	const canShare = typeof navigator.share === "function";

	return (
		<Sheet label={t("url.menuTitle")} onClose={close} width="sm" aboveKeyboard>
			<div className="break-all px-3 pb-2 text-caption text-th-text-secondary">{url}</div>
			{canShare && (
				<MenuItem
					hint={t("url.shareHint")}
					onClick={() => {
						close();
						navigator.share({ url }).catch(() => {});
					}}
				>
					{t("url.share")}
				</MenuItem>
			)}
			<MenuItem
				onClick={async () => {
					setCopied(await copyText(url));
				}}
			>
				{copied ? t("url.copied") : t("url.copy")}
			</MenuItem>
			<MenuItem
				onClick={() => {
					close();
					window.open(url, "_blank", "noopener,noreferrer");
				}}
			>
				{t("url.openHere")}
			</MenuItem>
			<Button variant="quiet" block onClick={close} className="mt-1">
				{t("common.cancel")}
			</Button>
		</Sheet>
	);
}
