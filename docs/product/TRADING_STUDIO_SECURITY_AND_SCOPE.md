# Trading & Financial Research Studio — Security, Licensing & Scope

## 1. Strict Simulation-Only Security Boundary
ULTRON AI's Trading Studio (`/api/studios/trading/*`) is a **read-only market research, deterministic historical backtesting, and virtual paper-trading simulation environment**.

### Hard Controls Against Real-Money Execution
1. **API Enforcement (`server.ts` & `server/studiosService.ts`)**:
   - Any request to `/api/studios/trading/paper/orders` containing `executionMode: 'live'`, `realMoney: true`, or a `brokerApiKey` is immediately rejected with HTTP `403` (`LIVE_TRADING_DISABLED`).
2. **Firestore Security Rules (`firestore.rules`)**:
   - `/paperTradingAccounts/{userId}` enforces `request.resource.data.liveTradingAllowed == false` at the database layer.
3. **Zero Broker Credential Storage**:
   - No UI form, API endpoint, or database collection accepts or stores exchange API keys, private keys, seed phrases, or brokerage credentials.

## 2. Open-Source Engine Audit & License Isolation
| Engine | License | Integration Status in ULTRON | Rationale |
| :--- | :--- | :--- | :--- |
| **Freqtrade** | `GPL-3.0-only` | `reference_only_license_isolated` | Strong copyleft license; zero Freqtrade source code is copied or linked into ULTRON. |
| **Hummingbot** | `Apache-2.0` | `concepts_adapted_simulation_only` | Permissive Apache-2.0 license; live exchange connectors excluded by safety policy. |
| **QuantConnect LEAN** | `Apache-2.0` | `concepts_adapted_simulation_only` | Permissive Apache-2.0 portfolio accounting & metric conventions adapted for local backtests. |
| **Jesse** | `MIT` | `concepts_adapted_simulation_only` | Permissive MIT indicator & candle simulation patterns adapted in clean TypeScript. |

## 3. Data Provenance & Indicator Integrity
- **Verified Historical Series**: Ships with curated daily historical candles (`BTC-USD-HIST`, `SPY-HIST`) with explicit date ranges and source labels, and accepts user-supplied historical OHLCV arrays.
- **No Fabricated Live Prices**: If a user queries an unconfigured ticker without supplying candles, `computeTechnicalIndicatorsAndRisk` returns `dataStatus: 'unavailable_unconfigured'` with null indicator values rather than inventing fake live market quotes.
- **Deterministic Indicators**: Computes `SMA(5)`, `SMA(10)`, `EMA(5)`, `RSI(7)`, `MACD(12,26,9)`, `Bollinger Bands(10, 2σ)`, annualized `Sharpe Ratio`, and `Max Drawdown %`.
