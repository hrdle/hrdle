import { Lock } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui/Button";
import { ErrorBanner } from "./ui/ErrorBanner";

interface LoginFormProps {
	onLogin: (password: string) => Promise<void>;
	isLoading: boolean;
	error: string | null;
}

export function LoginForm({ onLogin, isLoading, error }: LoginFormProps) {
	const { t } = useTranslation();
	const [password, setPassword] = useState("");

	const handleSubmit = async (e: FormEvent) => {
		e.preventDefault();
		try {
			await onLogin(password);
		} catch {
			// Error is handled by parent
		}
	};

	return (
		<div className="h-full flex items-center justify-center bg-th-bg">
			<div className="bg-th-surface p-8 rounded-card border border-th-border w-full max-w-sm">
				<div className="flex flex-col items-center gap-3 mb-8">
					<div className="w-10 h-10 rounded-control bg-th-surface-hover flex items-center justify-center">
						<Lock className="w-5 h-5 text-th-text-secondary" />
					</div>
					<h1 className="text-heading font-semibold text-th-text tracking-tight">
						Hrdle
					</h1>
				</div>

				<form onSubmit={handleSubmit} className="space-y-4">
					<div>
						<label
							htmlFor="password"
							className="block text-body font-medium text-th-text-secondary mb-1"
						>
							{t("auth.password")}
						</label>
						<input
							type="password"
							id="password"
							value={password}
							onChange={(e) => setPassword(e.target.value)}
							className="w-full min-h-tap px-3 bg-th-surface-hover border border-th-border rounded-chip text-th-text placeholder:text-th-text-muted focus:outline-none focus:border-th-text transition-colors"
							required
							disabled={isLoading}
						/>
					</div>

					{error && <ErrorBanner title={error} />}

					<Button type="submit" variant="primary" block disabled={isLoading}>
						{isLoading ? t("auth.authenticating") : t("auth.login")}
					</Button>
				</form>
			</div>
		</div>
	);
}
