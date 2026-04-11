// Lazy-import smithers observability to avoid crashing when the
// tsconfig path-mapping prevents Bun from resolving the real module.
let _renderPrometheusMetrics: (() => string) | undefined;
let _smithersMetrics: any;

try {
  // Use a variable so Bun doesn't statically analyze the import away
  const modPath = "smithers-orchestrator/observability";
  const mod = await import(/* @vite-ignore */ modPath);
  _renderPrometheusMetrics = mod.renderPrometheusMetrics;
  _smithersMetrics = mod.smithersMetrics;
} catch {
  // Smithers observability not available — stub it out
  _renderPrometheusMetrics = () => "";
  _smithersMetrics = {};
}

function renderPrometheusMetrics(): string {
  return _renderPrometheusMetrics ? _renderPrometheusMetrics() : "";
}
export const smithersMetrics = _smithersMetrics;

type MetricLabelValue = string | number | boolean | null | undefined;
type MetricLabels = Record<string, MetricLabelValue>;

type DurationHistogram = {
  count: number;
  sum: number;
  buckets: Map<number, number>;
};

const durationBuckets = [
  0.005,
  0.01,
  0.025,
  0.05,
  0.1,
  0.25,
  0.5,
  1,
  2.5,
  5,
  10,
] as const;

export const api_requests_total = new Map<string, number>();
export const api_errors_total = new Map<string, number>();
export const api_request_duration_seconds = new Map<string, DurationHistogram>();

export function incrementApiRequests(labels: MetricLabels) {
  incrementCounter(api_requests_total, labels);
}

export function incrementApiErrors(labels: MetricLabels) {
  incrementCounter(api_errors_total, labels);
}

export function recordApiRequestDuration(labels: MetricLabels, seconds: number) {
  const key = labelsKey(labels);
  let histogram = api_request_duration_seconds.get(key);
  if (!histogram) {
    histogram = {
      count: 0,
      sum: 0,
      buckets: new Map(durationBuckets.map((bucket) => [bucket, 0])),
    };
    api_request_duration_seconds.set(key, histogram);
  }

  const observed = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  histogram.count += 1;
  histogram.sum += observed;
  for (const bucket of durationBuckets) {
    if (observed <= bucket) {
      histogram.buckets.set(bucket, (histogram.buckets.get(bucket) ?? 0) + 1);
    }
  }
}

export function renderAllMetrics(): string {
  return joinMetricDocuments(renderPrometheusMetrics(), renderProductMetrics());
}

export function renderProductMetrics(): string {
  return [
    renderCounterMetric(
      "api_requests_total",
      "Total API requests handled by the Paperclip API.",
      api_requests_total,
    ),
    renderHistogramMetric(
      "api_request_duration_seconds",
      "API request duration in seconds.",
      api_request_duration_seconds,
    ),
    renderCounterMetric(
      "api_errors_total",
      "Total API requests that completed with an error status.",
      api_errors_total,
    ),
  ].join("\n");
}

export function resetApiMetricsForTest() {
  api_requests_total.clear();
  api_errors_total.clear();
  api_request_duration_seconds.clear();
}

function incrementCounter(counter: Map<string, number>, labels: MetricLabels) {
  const key = labelsKey(labels);
  counter.set(key, (counter.get(key) ?? 0) + 1);
}

function renderCounterMetric(name: string, help: string, counter: Map<string, number>) {
  const lines = [`# HELP ${name} ${escapePrometheusText(help)}`, `# TYPE ${name} counter`];
  if (counter.size === 0) {
    lines.push(`${name} 0`);
  } else {
    for (const [key, value] of sortedEntries(counter)) {
      lines.push(`${name}${formatPrometheusLabels(labelsFromKey(key))} ${formatPrometheusNumber(value)}`);
    }
  }
  return lines.join("\n") + "\n";
}

function renderHistogramMetric(
  name: string,
  help: string,
  histograms: Map<string, DurationHistogram>,
) {
  const lines = [`# HELP ${name} ${escapePrometheusText(help)}`, `# TYPE ${name} histogram`];
  if (histograms.size === 0) {
    const labels: ReadonlyArray<[string, string]> = [];
    for (const bucket of durationBuckets) {
      lines.push(`${name}_bucket${formatPrometheusLabels([...labels, ["le", String(bucket)]])} 0`);
    }
    lines.push(`${name}_bucket${formatPrometheusLabels([...labels, ["le", "+Inf"]])} 0`);
    lines.push(`${name}_sum 0`);
    lines.push(`${name}_count 0`);
  } else {
    for (const [key, histogram] of sortedEntries(histograms)) {
      const labels = labelsFromKey(key);
      for (const bucket of durationBuckets) {
        lines.push(
          `${name}_bucket${formatPrometheusLabels([...labels, ["le", String(bucket)]])} ${formatPrometheusNumber(histogram.buckets.get(bucket) ?? 0)}`,
        );
      }
      lines.push(
        `${name}_bucket${formatPrometheusLabels([...labels, ["le", "+Inf"]])} ${formatPrometheusNumber(histogram.count)}`,
      );
      lines.push(`${name}_sum${formatPrometheusLabels(labels)} ${formatPrometheusNumber(histogram.sum)}`);
      lines.push(`${name}_count${formatPrometheusLabels(labels)} ${formatPrometheusNumber(histogram.count)}`);
    }
  }
  return lines.join("\n") + "\n";
}

function sortedEntries<T>(map: Map<string, T>): [string, T][] {
  return [...map.entries()].sort(([left], [right]) => left.localeCompare(right));
}

function labelsKey(labels: MetricLabels): string {
  return JSON.stringify(normalizeLabels(labels));
}

function labelsFromKey(key: string): ReadonlyArray<[string, string]> {
  return Object.entries(JSON.parse(key) as Record<string, string>).sort(([left], [right]) =>
    left.localeCompare(right),
  );
}

function normalizeLabels(labels: MetricLabels): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels).sort(([left], [right]) => left.localeCompare(right))) {
    if (value === undefined || value === null) continue;
    normalized[key] = String(value);
  }
  return normalized;
}

function formatPrometheusLabels(labels: ReadonlyArray<[string, string]>): string {
  if (labels.length === 0) return "";
  return `{${labels
    .map(([key, value]) => `${sanitizeMetricName(key)}="${escapePrometheusLabelValue(value)}"`)
    .join(",")}}`;
}

function sanitizeMetricName(value: string): string {
  const next = value.replace(/[^a-zA-Z0-9_:]/g, "_");
  return /^[a-zA-Z_:]/.test(next) ? next : `_${next}`;
}

function escapePrometheusText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
}

function escapePrometheusLabelValue(value: string): string {
  return escapePrometheusText(value).replace(/"/g, '\\"');
}

function formatPrometheusNumber(value: number) {
  if (Number.isNaN(value)) return "NaN";
  if (value === Number.POSITIVE_INFINITY) return "+Inf";
  if (value === Number.NEGATIVE_INFINITY) return "-Inf";
  return String(value);
}

function joinMetricDocuments(...documents: string[]) {
  const body = documents
    .map((document) => document.trim())
    .filter(Boolean)
    .join("\n\n");
  return body ? `${body}\n` : "";
}
