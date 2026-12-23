import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { useMarkColor } from "../../hooks/useMarkColor";
import { useTranslation } from "react-i18next";
import { LOCAL_PEER_ID, type PeerClientView } from "../../../../shared/types";
import { MenuItem } from "../ui/MenuItem";
import { Sheet } from "../ui/Sheet";
import { PickerField } from "./PickerField";

/** Which machine a new session runs on, chosen from a sheet as the agent is. */
export function MachinePicker({
	peers,
	value,
	onChange,
	compact = false,
	hint,
}: {
	peers: PeerClientView[];
	value: string;
	onChange: (peerId: string) => void;
	compact?: boolean;
	hint?: string;
}) {
	const { t } = useTranslation();
	const markColor = useMarkColor();
	const [open, setOpen] = useState(false);
	const labelId = useId();
	const valueId = useId();
	const fieldLabel = t("session.machine");
	const dot = (peer: PeerClientView) => (
		<span aria-hidden="true" className="block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: markColor(peer.color) }} />
	);
	const name = (peer: PeerClientView) =>
		peer.id === LOCAL_PEER_ID && !compact ? t("session.thisMachine", { name: peer.nickname }) : peer.nickname;
	const current = peers.find((p) => p.id === value);

	return (
		<>
			<PickerField
				label={fieldLabel}
				labelId={labelId}
				valueId={valueId}
				value={current ? name(current) : value}
				hint={hint}
				compact={compact}
				open={open}
				onOpen={() => setOpen(true)}
				testId="machine-picker"
			/>
			{open &&
				createPortal(
					<Sheet label={fieldLabel} title width="sm" aboveKeyboard onClose={() => setOpen(false)}>
						<div className="flex flex-col" data-testid="machine-picker-list">
							{peers.map((peer) => {
								const offline = peer.id !== LOCAL_PEER_ID && peer.status !== "online";
								return (
									<MenuItem
										key={peer.id}
										icon={dot(peer)}
										selected={peer.id === value}
										disabled={offline}
										hint={offline ? t("session.machineOffline") : undefined}
										onClick={() => {
											onChange(peer.id);
											setOpen(false);
										}}
									>
										{peer.id === LOCAL_PEER_ID ? t("session.thisMachine", { name: peer.nickname }) : peer.nickname}
									</MenuItem>
								);
							})}
						</div>
					</Sheet>,
					document.body,
				)}
		</>
	);
}
