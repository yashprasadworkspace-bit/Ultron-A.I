# AI Tools Discovery Studio — Specification

## 1. Taxonomy & Verified Catalog
The AI Tools Discovery Studio (`server/studiosService.ts` & `/api/studios/discovery/*`) provides a curated directory spanning all **17 required categories**:
1. `chatbots`
2. `coding`
3. `website_generation`
4. `app_development`
5. `image_generation`
6. `video_generation`
7. `audio_music`
8. `presentation_creation`
9. `writing`
10. `research`
11. `marketing`
12. `productivity`
13. `automation`
14. `design`
15. `education`
16. `finance`
17. `data_analysis`

## 2. Provenance & Pricing Honesty
Each `AiToolEntry` includes:
- `pricingModel`: `'free_open_source' | 'freemium' | 'paid' | 'unverified'`
- `pricingSummary`: Displays explicit verified model details or `"Pricing not verified"` when commercial pricing changes frequently and cannot be statically guaranteed.
- `openSource`: Boolean flag paired with explicit SPDX license identifier (`MIT`, `Apache-2.0`, `AGPL-3.0`, or `null` for proprietary services).
- `lastVerifiedAt` and `sourceReference`: Explicit provenance URL and verification date.

## 3. Suitability Recommendation Engine
`searchAndRecommendAiTools(filters)` evaluates user queries across category, free/open-source preference, and skill level (`beginner`, `intermediate`, `advanced`), returning a per-tool `suitabilityExplanation` explaining *why* the tool matches the user's constraints and offering open-source alternatives for paid tools.

## 4. Transparent Community Tier Ranking & Reviews
- **No Fabricated Votes or Reviews**: All tools initialize with `0` votes (`computedTier: 'UNRANKED'`) and `0` reviews.
- **One Vote Per Caller Per Tool**: `submitToolTierVote` keys votes by `${callerId}::${toolId}` so repeated votes update the caller's existing vote rather than inflating counts.
- **Tier Mapping**: `S` (4.5+), `A` (3.5–4.49), `B` (2.5–3.49), `C` (1.5–2.49), `D` (<1.5).
- **Moderation & Abuse Prevention**: `submitToolReview` enforces length bounds and flags prompt-injection, XSS, or spam URL patterns (`moderationStatus: 'flagged_for_review'`).

## 5. Cached Official GitHub Intelligence
`fetchGitHubRepoIntelligence` validates `owner` and `repo` against strict alphanumeric regexes (`^[A-Za-z0-9_.-]{1,100}$`) to prevent SSRF, queries `https://api.github.com/repos/{owner}/{repo}`, and caches results in `BoundedTtlCache` (30-minute TTL). When offline or rate-limited, it returns a deterministic catalog snapshot labeled `source: 'cached_fallback'`.
