import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/studio/AppShell";
import { providerStatus } from "@/lib/jobs.functions";
import { PageHeader, Panel, Pill } from "@/components/layout/Page";
import { RecorderSetup } from "@/components/studio/LivePanel";
import { AiPanel } from "@/components/settings/AiPanel";
import { CategoriesPanel } from "@/components/settings/CategoriesPanel";

export const Route = createFileRoute("/settings")({
  head: () => ({ meta: [
    { title: "Настройки — Inverk Clips" }, { name: "description", content: "Сервисы, рекордер эфиров и токены." },
    { property: "og:title", content: "Настройки — Inverk Clips" }, { property: "og:description", content: "Подключённые сервисы." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <Settings />}</AppShell>,
});

const PROVIDERS = [
  { id: "ai", secret: "FAL_KEY", name: "ИИ-анализ (fal.ai)", what: "Кадры эфиров, события, оценка диалогов, описания клипов и сценарии — модели OpenRouter на балансе fal.ai.", url: "" },
  { id: "tavily", secret: "TAVILY_API_KEY", name: "Tavily", what: "Факты и ссылки. Веб-поиск не даёт права скачивать или использовать видео.", url: "https://app.tavily.com" },
  { id: "fal", secret: "FAL_KEY", name: "fal.ai", what: "Транскрипт, таймкоды, нарезка, сборка, 9:16 и субтитры. Оплата по использованию.", url: "https://fal.ai/dashboard/keys" },
  { id: "atlas", secret: "ATLAS_CLOUD_API_KEY", name: "Atlas Cloud", what: "Озвучка; иллюстрации только по явному запросу. Используется баланс аккаунта, без новой подписки.", url: "https://www.atlascloud.ai/console" },
] as const;
const MODES = [
  { name: "Видео → нарезка с оригинальным звуком", need: ["fal"] },
  { name: "Видео → нарезка / сборка с озвучкой", need: ["fal", "atlas"] },
  { name: "По нише / Смешанный → факты + своё видео", need: ["tavily", "fal", "atlas"] },
] as const;

function Settings() {
  const fn = useServerFn(providerStatus);
  const s = useQuery({ queryKey: ["providers"], queryFn: () => fn() }).data as Record<string, unknown> | undefined;
  const ok = (id: string) => !!s?.[id];
  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title="Настройки" description="Подключённые сервисы, рекордер эфиров и токены." />

      <Panel title="Сервисы" description="Ключи хранятся только на сервере: Lovable → Project Settings → Secrets → Add secret (точное имя, например FAL_KEY). Не вставляйте ключи в чат или поля приложения." bodyClassName="p-0">
        {PROVIDERS.map((p) => (
          <div key={p.id} className="flex items-start justify-between gap-4 border-b border-border px-4 py-3 last:border-0">
            <div className="min-w-0">
              <div className="text-sm font-medium">{p.name} <span className="font-mono text-[11px] text-muted-foreground">{p.secret}</span></div>
              <div className="text-xs text-muted-foreground">{p.what} {p.url && <a href={p.url} target="_blank" rel="noreferrer noopener" className="text-info underline">получить ключ</a>}</div>
            </div>
            <Pill tone={s === undefined ? "muted" : ok(p.id) ? "primary" : "warning"}>{s === undefined ? "…" : ok(p.id) ? "подключено" : "не подключено"}</Pill>
          </div>
        ))}
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <div><div className="text-sm font-medium">Публикация в TikTok</div><div className="text-xs text-muted-foreground">Через Buffer на вашем VPS — каналы, черновики и публикация в разделе <Link to="/control" className="text-info underline">TikTok и VPS</Link>.</div></div>
          <Pill tone="info">Buffer</Pill>
        </div>
      </Panel>

      <CategoriesPanel />

      <AiPanel />

      <Panel title="Что нужно для каждого типа ролика" bodyClassName="p-0">
        {MODES.map((m) => (
          <div key={m.name} className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5 text-sm last:border-0">
            <span>{m.name}</span>
            <span className="flex gap-1">{m.need.map((n) => <Pill key={n} tone={ok(n) ? "primary" : "warning"} className="font-mono text-[10px]">{PROVIDERS.find((p) => p.id === n)?.secret}</Pill>)}</span>
          </div>
        ))}
      </Panel>

      <Panel title="Рекордер эфиров" description="Записывает свои эфиры (или с разрешением) на вашем компьютере и режет из них клипы по найденным моментам.">
        <RecorderSetup />
      </Panel>

      <Panel title="Как работает фон">
        <div className="space-y-2 text-xs text-muted-foreground">
          <p>Пока вкладка открыта, задачи продвигаются каждые ~5 с. Когда вкладка закрыта, их продвигает фоновый планировщик — но только у опубликованного приложения.</p>
          <p>Не поддерживается: прямой импорт видео с YouTube/Twitch по ссылке (нужна своя запись или рекордер), обход DRM и логинов.</p>
        </div>
      </Panel>
    </div>
  );
}
