# Raw Astra Responses live probe

Observed on 2026-12-26 from the merged raw transport at `717d456`.

| Field | Value |
| --- | --- |
| Endpoint | `http://127.0.0.1:15720/v1/responses` |
| Model | `ccs-pirte-copy/gpt-6.3-astra` |
| Reasoning | `max` |
| Tools | empty |
| POST attempts | 1 |
| HTTP status | 200 |
| Text length | 8 UTF-8 bytes |
| Expected text | matched `ASTRA_OK` |
| Input tokens | 3,486 |
| Output tokens | 7 |
| Cached input tokens | 0 |
| Reasoning output tokens | 0 |
| Transport elapsed | 3,532 ms |
| Cost | null |

The probe used one request with no retry, no CLI process, no response-body logging, no response-header logging and no credential output.

## Descriptive comparison

The earlier CLI smoke recorded 8,438 input tokens, 7 output tokens and about 5,661 ms for one request. This raw probe recorded 3,486 input tokens and 3,532 ms. The difference is descriptive only because the two observations are single runs with different request paths and no paired benchmark.
