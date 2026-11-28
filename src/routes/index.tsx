import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/studio/AppShell";
import { Overview } from "@/components/overview/Overview";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [
    { title: "Обзор — Inverk Clips" }, { name: "description", content: "Эфиры, клипы и публикация: что происходит сейчас." },
    { property: "og:title", content: "Обзор — Inverk Clips" }, { property: "og:description", content: "Эфиры, клипы и публикация." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <Overview />}</AppShell>,
});
