import { t } from "./i18n";

export const pullLabel = (px: number) => (px >= 80 ? t("Release to refresh") : t("Pull to refresh"));
