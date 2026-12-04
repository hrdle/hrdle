import type { TFunction } from "i18next";
import type { ExtendedSessionResponse } from "../../../shared/types";

/**
 * The name a session is shown under. The main is always "Main": its workspace
 * label is ordinary herdr text, and an agent following a workspace naming
 * convention rewrites it with every task.
 */
export function sessionTitle(
	session: Pick<ExtendedSessionResponse, "name" | "main" | "customTitle">,
	t: TFunction,
): string {
	if (session.main) return t("main.name");
	return session.customTitle || session.name;
}
