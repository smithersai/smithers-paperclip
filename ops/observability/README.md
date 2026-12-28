# Paperclip API alerts

**Leave these rules disabled** unless a restricted collector already scrapes the
self-managed server's admin-only `GET /api/metrics` safely. Keep the endpoint
private. Never give Prometheus personal sessions or admin credentials, weaken
authentication or expose the local board to enable scraping.

Check that `up{job="paperclip-api"}` returns 1 for each expected instance and
that the collector preserves the same `job` and `instance` on application metrics.
Use a scrape interval of one minute or less. Validate from the repository root
with Prometheus tools (tested with 3.17.0).

```sh
promtool check rules ops/observability/paperclip.rules.yml
promtool test rules ops/observability/paperclip.test.yml
```

Include only `paperclip.rules.yml` in Prometheus `rule_files`, reload and confirm
the `paperclip-api` group evaluates successfully. To disable, remove that entry
and reload. Use the existing alert routing for critical and warning severities.

## Triage

| Alert | Trigger and first check |
| --- | --- |
| PaperclipScrapeUnavailable | A scrape fails for 5 minutes or the entire job is absent for 5 minutes. Inspect target discovery and the last scrape error. Check server readiness separately at `GET /api/health`. A single target removed from discovery needs a separate inventory check. |
| PaperclipSmithersMetricsUnavailable | Scrapes succeed for 5 minutes without a renderer gauge equal to 1. Check collector filters, the deployed build and `Smithers metrics unavailable` logs for load or render failures. |
| PaperclipEventBridgeFailure | Startup attachment failed or a stage recorded a new failure in the last 5 minutes. Check the gateway handler for `attach`, SQLite for `sequence` or `lookup`, event translation for `projection`, listeners for `subscriber` and WebSocket delivery for `send`. Attachment failure persists until a healthy restart. |
| PaperclipHighApiErrorRate | For 10 minutes one instance exceeds 5% HTTP 5xx with at least 100 estimated requests per rolling 5 minutes. Health, status and metrics routes are excluded. Check `request completed` logs by method, route template and status. |

Find affected instances and bridge stages. The attachment counter can already
be positive at the first scrape. Other counters need at least two samples.

```promql
paperclip_smithers_metrics_available{job="paperclip-api"}
```

```promql
paperclip_event_bridge_failures_total{job="paperclip-api",stage="attach"} > 0
or increase(paperclip_event_bridge_failures_total{job="paperclip-api",stage!="attach"}[5m]) > 0
```

Rank failing routes and compare their 95th percentile latency in seconds.

```promql
topk(10, sum by (instance, method, path, status) (
  increase(api_requests_total{job="paperclip-api",status=~"5..",path!~"/api/((health|status)(/status)?|metrics)"}[5m])
) > 0)
```

```promql
histogram_quantile(0.95, sum by (instance, method, path, le) (
  rate(api_request_duration_seconds_bucket{job="paperclip-api",path!~"/api/((health|status)(/status)?|metrics)"}[5m])
))
```
