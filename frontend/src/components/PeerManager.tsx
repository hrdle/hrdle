import { ChevronDown, ChevronUp, Pencil, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type DiscoveredPeer,
	LOCAL_PEER_ID,
	type PeerClientView,
	type PeerDiscoverResponse,
} from "../../../shared/types";
import { IDENTITY } from "../../../shared/identity";
import { useMarkColor } from "../hooks/useMarkColor";
import { usePeers } from "../hooks/usePeers";
import { authFetch } from "../services/api";
import { Group, fieldClass } from "./settings/parts";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { ErrorBanner } from "./ui/ErrorBanner";
import { IconButton } from "./ui/IconButton";

const API_BASE = import.meta.env.VITE_API_URL || "";

/** A server's own badge colour, chosen by the person: data, not the palette. */
const COLOR_OPTIONS = [
	"#10b981", "#3b82f6", "#f59e0b", "#ec4899",
	"#8b5cf6", "#06b6d4", "#f97316", "#84cc16",
	"#ef4444", "#a855f7", "#14b8a6", "#eab308",
];

function StatusTag({ peer }: { peer: PeerClientView }) {
	const { t } = useTranslation();
	const status = peer.id === LOCAL_PEER_ID ? "local" : peer.status;
	const known = ["local", "online", "offline", "unauthorized"].includes(status);
	return (
		<span
			className={`inline-flex shrink-0 items-center rounded-chip border px-1.5 py-px text-caption font-medium ${
				status === "offline"
					? "border-danger/40 text-danger"
					: status === "unauthorized"
						? "border-th-text-muted text-th-text"
						: "border-th-border text-th-text-muted"
			}`}
		>
			{t(`peers.status.${known ? status : "unknown"}`)}
		</span>
	);
}

function ColorSwatch({ color, selected, onClick }: { color: string; selected: boolean; onClick: () => void }) {
	const { t } = useTranslation();
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={selected}
			aria-label={t("peers.color", { color })}
			className="grid h-tap w-tap place-items-center rounded-full"
		>
			<span
				className={`block h-7 w-7 rounded-full border-2 transition-transform ${
					selected ? "scale-110 border-th-text" : "border-transparent"
				}`}
				style={{ backgroundColor: color }}
			/>
		</button>
	);
}

function Field({ id, label, children }: { id?: string; label: React.ReactNode; children: React.ReactNode }) {
	return (
		<div className="space-y-1">
			{id ? (
				<label htmlFor={id} className="block text-caption text-th-text-muted">
					{label}
				</label>
			) : (
				<div className="text-caption text-th-text-muted">{label}</div>
			)}
			{children}
		</div>
	);
}

function FormFrame({
	title,
	onCancel,
	onSubmit,
	children,
}: {
	title: string;
	onCancel: () => void;
	onSubmit: (e: FormEvent) => void;
	children: React.ReactNode;
}) {
	const { t } = useTranslation();
	return (
		<form onSubmit={onSubmit} className="space-y-3 px-4 py-3">
			<div className="flex items-center justify-between">
				<h4 className="text-title font-semibold text-th-text">{title}</h4>
				<IconButton label={t("common.cancel")} icon={<X />} onClick={onCancel} />
			</div>
			{children}
		</form>
	);
}

interface AddFormProps {
	onSubmit: (input: { nickname: string; url: string; password: string; color?: string }) => Promise<void>;
	onCancel: () => void;
	initialNickname?: string;
	initialUrl?: string;
}

function AddPeerForm({ onSubmit, onCancel, initialNickname, initialUrl }: AddFormProps) {
	const { t } = useTranslation();
	const [nickname, setNickname] = useState(initialNickname ?? "");
	const [url, setUrl] = useState(initialUrl ?? "https://");
	const [password, setPassword] = useState("");
	const [color, setColor] = useState<string | undefined>(undefined);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const handleSubmit = async (e: FormEvent) => {
		e.preventDefault();
		setSubmitting(true);
		setError(null);
		try {
			await onSubmit({ nickname, url, password, color });
		} catch (err) {
			setError(err instanceof Error ? err.message : t("peers.addFailed"));
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<FormFrame title={t("peers.addTitle")} onCancel={onCancel} onSubmit={handleSubmit}>
			<Field id="peer-nickname" label={t("peers.nickname")}>
				<input
					id="peer-nickname"
					type="text"
					value={nickname}
					onChange={(e) => setNickname(e.target.value)}
					placeholder="💻 MacBook Air"
					required
					className={fieldClass}
				/>
			</Field>
			<Field id="peer-url" label="URL">
				<input
					id="peer-url"
					type="url"
					value={url}
					onChange={(e) => setUrl(e.target.value)}
					placeholder={`https://mac.tailnet.ts.net:${IDENTITY.defaultPort}`}
					required
					className={`${fieldClass} font-mono`}
				/>
			</Field>
			<Field id="peer-password" label={t("peers.password")}>
				<input
					id="peer-password"
					type="password"
					value={password}
					onChange={(e) => setPassword(e.target.value)}
					className={fieldClass}
				/>
			</Field>
			<Field label={t("peers.colorOptional")}>
				<div className="flex flex-wrap">
					{COLOR_OPTIONS.map((c) => (
						<ColorSwatch key={c} color={c} selected={color === c} onClick={() => setColor(c === color ? undefined : c)} />
					))}
				</div>
			</Field>
			{error && <ErrorBanner title={t("peers.addFailed")}>{error}</ErrorBanner>}
			<div className="flex justify-end gap-2">
				<Button variant="quiet" onClick={onCancel}>
					{t("common.cancel")}
				</Button>
				<Button type="submit" variant="primary" disabled={submitting}>
					{submitting ? t("peers.checking") : t("peers.add")}
				</Button>
			</div>
		</FormFrame>
	);
}

interface EditFormProps {
	peer: PeerClientView;
	onSubmit: (input: { nickname?: string; color?: string; password?: string }) => Promise<void>;
	onCancel: () => void;
}

function EditPeerForm({ peer, onSubmit, onCancel }: EditFormProps) {
	const { t } = useTranslation();
	const [nickname, setNickname] = useState(peer.nickname);
	const [color, setColor] = useState(peer.color);
	const [password, setPassword] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const handleSubmit = async (e: FormEvent) => {
		e.preventDefault();
		setSubmitting(true);
		setError(null);
		try {
			const input: { nickname?: string; color?: string; password?: string } = {};
			if (nickname !== peer.nickname) input.nickname = nickname;
			if (color !== peer.color) input.color = color;
			if (password) input.password = password;
			await onSubmit(input);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("peers.editFailed"));
		} finally {
			setSubmitting(false);
		}
	};

	const isLocal = peer.id === LOCAL_PEER_ID;

	return (
		<FormFrame title={t("peers.editTitle")} onCancel={onCancel} onSubmit={handleSubmit}>
			<Field id="edit-nickname" label={t("peers.nickname")}>
				<input
					id="edit-nickname"
					type="text"
					value={nickname}
					onChange={(e) => setNickname(e.target.value)}
					required
					className={fieldClass}
				/>
			</Field>
			<Field label={t("peers.colorLabel")}>
				<div className="flex flex-wrap">
					{COLOR_OPTIONS.map((c) => (
						<ColorSwatch key={c} color={c} selected={color === c} onClick={() => setColor(c)} />
					))}
				</div>
			</Field>
			{!isLocal && (
				<Field id="edit-password" label={t("peers.passwordAgain")}>
					<input
						id="edit-password"
						type="password"
						value={password}
						onChange={(e) => setPassword(e.target.value)}
						className={fieldClass}
					/>
				</Field>
			)}
			{error && <ErrorBanner title={t("peers.editFailed")}>{error}</ErrorBanner>}
			<div className="flex justify-end gap-2">
				<Button variant="quiet" onClick={onCancel}>
					{t("common.cancel")}
				</Button>
				<Button type="submit" variant="primary" disabled={submitting}>
					{submitting ? t("peers.saving") : t("peers.save")}
				</Button>
			</div>
		</FormFrame>
	);
}

/**
 * The servers this one reaches, and the ones it could. Lives in Settings: a
 * server added here is a server the whole app talks to, which is a setting
 * rather than something to read off the dashboard.
 */
export function PeerManager() {
	const markColor = useMarkColor();
	const { t } = useTranslation();
	const { peers, isLoading, error, refresh, addPeer, updatePeer, deletePeer, verifyPeer, reorderPeers } = usePeers();
	const [adding, setAdding] = useState(false);
	const [addPrefill, setAddPrefill] = useState<{ nickname: string; url: string } | null>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [verifyingId, setVerifyingId] = useState<string | null>(null);
	const [discovering, setDiscovering] = useState(false);
	const [askDiscover, setAskDiscover] = useState(false);
	const [discovered, setDiscovered] = useState<DiscoveredPeer[] | null>(null);
	const [discoverError, setDiscoverError] = useState<string | null>(null);
	const [removing, setRemoving] = useState<PeerClientView | null>(null);

	const handleAdd = async (input: { nickname: string; url: string; password: string; color?: string }) => {
		await addPeer(input);
		setAdding(false);
		setAddPrefill(null);
	};

	// Asked every time, so this never looks like an unannounced port scan on a
	// network that is not the tailnet.
	const handleDiscover = async () => {
		setAskDiscover(false);
		setDiscovering(true);
		setDiscoverError(null);
		try {
			const res = await authFetch(`${API_BASE}/api/peers/discover`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as PeerDiscoverResponse;
			setDiscovered(data.discovered);
		} catch (err) {
			setDiscoverError(err instanceof Error ? err.message : t("peers.discoverFailed"));
		} finally {
			setDiscovering(false);
		}
	};

	const handlePickDiscovered = (d: DiscoveredPeer) => {
		if (d.alreadyRegistered) return;
		setAddPrefill({ nickname: d.displayName, url: d.url });
		setAdding(true);
		setDiscovered(null);
	};

	const handleEdit = async (id: string, input: { nickname?: string; color?: string; password?: string }) => {
		await updatePeer(id, input);
		setEditingId(null);
	};

	const handleDelete = async (peer: PeerClientView) => {
		setRemoving(null);
		if (peer.id === LOCAL_PEER_ID) return;
		await deletePeer(peer.id);
	};

	// The order is not only how this list is drawn: it is the order of machines
	// in the merged list the glasses receive (backend/src/services/peer-sessions.ts),
	// and Local moves like any other because "that machine first" is decided
	// here. Buttons rather than drag, so a ring mouse can work them.
	const handleMove = async (index: number, delta: number) => {
		const next = [...peers];
		const [moved] = next.splice(index, 1);
		next.splice(index + delta, 0, moved);
		await reorderPeers(next.map((p) => p.id));
	};

	const handleVerify = async (peer: PeerClientView) => {
		setVerifyingId(peer.id);
		try {
			await verifyPeer(peer.id);
		} catch {
			/* the error surfaces through peer.status */
		} finally {
			setVerifyingId(null);
		}
	};

	return (
		<>
			<div className="flex flex-wrap items-center justify-end gap-2">
				<IconButton label={t("peers.reload")} icon={<RefreshCw />} onClick={() => void refresh()} />
				<Button icon={<Search className="h-4 w-4" />} onClick={() => setAskDiscover(true)} disabled={discovering}>
					{discovering ? t("peers.discovering") : t("peers.discover")}
				</Button>
				<Button
					variant="primary"
					icon={<Plus className="h-4 w-4" />}
					onClick={() => {
						setAddPrefill(null);
						setAdding(true);
					}}
					disabled={adding}
				>
					{t("peers.addTitle")}
				</Button>
			</div>

			{error && <ErrorBanner title={t("peers.loadFailed")}>{error}</ErrorBanner>}
			{discoverError && (
				<ErrorBanner title={t("peers.discoverFailed")} onDismiss={() => setDiscoverError(null)}>
					{discoverError}
				</ErrorBanner>
			)}

			{discovered !== null && (
				<Group title={t("peers.found", { count: discovered.length })}>
					{discovered.length === 0 ? (
						<p className="px-4 py-3 text-body text-th-text-muted">
							{t("peers.foundNone", { port: IDENTITY.defaultPort })}
						</p>
					) : (
						discovered.map((d) => (
							<div key={d.hostname} className="flex min-h-14 items-center gap-3 px-4 py-2">
								<div className={`min-w-0 flex-1 ${d.alreadyRegistered ? "opacity-60" : ""}`}>
									<div className="flex items-center gap-2">
										<span className="truncate text-title text-th-text">{d.displayName}</span>
										{d.version && (
											<span className="font-mono text-caption text-th-text-muted">v{d.version}</span>
										)}
									</div>
									<div className="mt-0.5 truncate font-mono text-caption text-th-text-muted">
										{d.hostname}
										{d.alreadyRegistered && d.registeredAs && ` → ${d.registeredAs}`}
									</div>
								</div>
								{d.alreadyRegistered ? (
									<span className="text-caption text-th-text-muted">{t("peers.registered")}</span>
								) : (
									<Button onClick={() => handlePickDiscovered(d)}>{t("peers.add")}</Button>
								)}
							</div>
						))
					)}
					<div className="flex justify-end px-2 py-1">
						<Button variant="quiet" onClick={() => setDiscovered(null)}>
							{t("common.close")}
						</Button>
					</div>
				</Group>
			)}

			{adding && (
				<Group>
					<AddPeerForm
						onSubmit={handleAdd}
						onCancel={() => {
							setAdding(false);
							setAddPrefill(null);
						}}
						initialNickname={addPrefill?.nickname}
						initialUrl={addPrefill?.url}
					/>
				</Group>
			)}

			<Group title={t("peers.list")} scope="server">
				{isLoading ? (
					<p className="px-4 py-3 text-body text-th-text-muted">{t("common.loading")}</p>
				) : (
					peers.map((peer, index) =>
						editingId === peer.id ? (
							<EditPeerForm
								key={peer.id}
								peer={peer}
								onSubmit={(input) => handleEdit(peer.id, input)}
								onCancel={() => setEditingId(null)}
							/>
						) : (
							<div key={peer.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-2 pl-4">
								<span
									aria-hidden="true"
									className="h-8 w-1 shrink-0 rounded-full"
									style={{ backgroundColor: markColor(peer.color) }}
								/>
								<div className="min-w-0 flex-1 basis-40">
									<div className="flex items-center gap-2">
										<span className="truncate text-title text-th-text">{peer.nickname}</span>
										<StatusTag peer={peer} />
									</div>
									{peer.url !== "self" && (
										<div className="mt-0.5 truncate font-mono text-caption text-th-text-muted">{peer.url}</div>
									)}
									{peer.errorMessage && <div className="mt-0.5 text-caption text-danger">{peer.errorMessage}</div>}
								</div>
								<div className="ml-auto flex shrink-0 items-center">
									<IconButton
										label={t("peers.moveUp")}
										icon={<ChevronUp />}
										onClick={() => void handleMove(index, -1)}
										disabled={index === 0}
									/>
									<IconButton
										label={t("peers.moveDown")}
										icon={<ChevronDown />}
										onClick={() => void handleMove(index, 1)}
										disabled={index === peers.length - 1}
									/>
									{peer.id !== LOCAL_PEER_ID && (
										<IconButton
											label={t("peers.verify")}
											icon={<RefreshCw className={verifyingId === peer.id ? "animate-spin motion-reduce:animate-none" : ""} />}
											onClick={() => void handleVerify(peer)}
											disabled={verifyingId === peer.id}
										/>
									)}
									<IconButton label={t("peers.edit")} icon={<Pencil />} onClick={() => setEditingId(peer.id)} />
									{peer.id !== LOCAL_PEER_ID && (
										<IconButton
											label={t("peers.remove")}
											icon={<Trash2 />}
											onClick={() => setRemoving(peer)}
											className="text-danger hover:text-danger"
										/>
									)}
								</div>
							</div>
						),
					)
				)}
			</Group>

			<p className="px-1 text-body text-th-text-muted">{t("peers.note")}</p>

			{askDiscover && (
				<Dialog
					title={t("peers.discoverTitle")}
					message={t("peers.discoverConfirm", { port: IDENTITY.defaultPort })}
					confirmLabel={t("peers.discover")}
					onConfirm={() => void handleDiscover()}
					onClose={() => setAskDiscover(false)}
				/>
			)}
			{removing && (
				<Dialog
					title={t("peers.removeTitle", { name: removing.nickname })}
					message={t("peers.removeConfirm", { name: removing.nickname })}
					confirmLabel={t("peers.remove")}
					danger
					onConfirm={() => void handleDelete(removing)}
					onClose={() => setRemoving(null)}
				/>
			)}
		</>
	);
}
