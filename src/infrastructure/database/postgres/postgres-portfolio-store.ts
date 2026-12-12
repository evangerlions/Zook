import type { LightTickOwner } from "../../../modules/lighttick/lighttick.types.ts";
import type { PortfolioRepository, PortfolioWork, PortfolioFact, SavedPortfolio, PortfolioSummary, SavedValuation } from "../../../modules/lighttick/investments/portfolio/portfolio.types.ts";
import { decimalInput } from "../../../modules/lighttick/investments/decimal.ts";
import { fail } from "../../../modules/lighttick/learning/native-learning.validation.ts";
type Query = (sql: string, args?: unknown[]) => Promise<{
    rows: Record<string, any>[];
}>;
export class PostgresPortfolioStore implements PortfolioRepository {
    constructor(readonly query: Query) { }
    private factRow(r: Record<string, any>): PortfolioFact { return { ...r.payload, ...(r.payload.kind === "fund_nav" ? { nav: decimalInput(r.nav, true) } : {}) }; }
    async fact(o: LightTickOwner, id: string, revision?: number) { const r = revision === undefined ? await this.query('SELECT payload,nav::text FROM zook_lighttick_portfolio_facts WHERE app_id=$1 AND user_id=$2 AND id=$3', [o.appId, o.userId, id]) : await this.query('SELECT payload,nav::text FROM zook_lighttick_portfolio_versions WHERE app_id=$1 AND user_id=$2 AND id=$3 AND revision=$4', [o.appId, o.userId, id, revision]); return r.rows[0] ? this.factRow(r.rows[0]) : undefined; }
    async facts(o: LightTickOwner, account: string) { return (await this.query('SELECT payload,nav::text FROM zook_lighttick_portfolio_facts WHERE app_id=$1 AND user_id=$2 AND account_id=$3 ORDER BY id COLLATE "C" LIMIT 501', [o.appId, o.userId, account])).rows.map(r => this.factRow(r)); }
    async history(o: LightTickOwner, id: string) { return (await this.query('SELECT payload,nav::text FROM zook_lighttick_portfolio_versions WHERE app_id=$1 AND user_id=$2 AND id=$3 ORDER BY revision DESC LIMIT 501', [o.appId, o.userId, id])).rows.map(r => this.factRow(r)); }
    async saveFact(o: LightTickOwner, f: PortfolioFact, base: number) {
        const { nav, ...payload } = f.kind === "fund_nav" ? f : { ...f, nav: null }, args = [o.appId, o.userId, f.id, f.account_id, f.kind, f.instrument_id, f.revision, nav, JSON.stringify(payload)];
        const r = base === 0 ? await this.query('INSERT INTO zook_lighttick_portfolio_facts (app_id,user_id,id,account_id,kind,instrument_id,revision,nav,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9::jsonb) ON CONFLICT DO NOTHING RETURNING id', args) : await this.query("UPDATE zook_lighttick_portfolio_facts SET revision=$7,nav=$8::numeric,payload=$9::jsonb WHERE app_id=$1 AND user_id=$2 AND id=$3 AND account_id=$4 AND kind=$5 AND kind='notice' AND instrument_id=$6 AND revision=$10 RETURNING id", [...args, base]);
        if (!r.rows.length)
            fail(409, "Portfolio fact changed or NAV is immutable.");
        await this.query('INSERT INTO zook_lighttick_portfolio_versions(app_id,user_id,id,revision,nav,payload) VALUES($1,$2,$3,$4,$5::numeric,$6::jsonb)', [o.appId, o.userId, f.id, f.revision, nav, JSON.stringify(payload)]);
    }
    async work(o: LightTickOwner, id: string): Promise<PortfolioWork | undefined> { return (await this.query('SELECT payload FROM zook_lighttick_portfolio_work WHERE app_id=$1 AND user_id=$2 AND id=$3', [o.appId, o.userId, id])).rows[0]?.payload; }
    async summaries(o: LightTickOwner, account?: string): Promise<PortfolioSummary[]> { return (await this.query(`SELECT (payload - ARRAY['appId','userId','context','output','fence','lease_until','request_key','command_keys']) || jsonb_build_object('has_output',payload->'output'<>'null'::jsonb) AS summary FROM zook_lighttick_portfolio_work WHERE app_id=$1 AND user_id=$2 AND ($3::text IS NULL OR account_id=$3) ORDER BY id COLLATE "C" LIMIT 201`, [o.appId, o.userId, account ?? null])).rows.map(r => r.summary); }
    async count(o: LightTickOwner, since?: string) { return Number((await this.query('SELECT count(*)::int AS n FROM zook_lighttick_portfolio_work WHERE app_id=$1 AND user_id=$2 AND ($3::timestamptz IS NULL OR created_at>=$3::timestamptz)', [o.appId, o.userId, since ?? null])).rows[0].n); }
    async active(o: LightTickOwner, now: string) { return Number((await this.query("SELECT count(*)::int AS n FROM zook_lighttick_portfolio_work WHERE app_id=$1 AND user_id=$2 AND status='running' AND lease_until>$3::timestamptz", [o.appId, o.userId, now])).rows[0].n); }
    async saveWork(w: PortfolioWork, base: number) { const args = [w.appId, w.userId, w.id, w.account_id, w.revision, w.status, w.lease_until, w.created_at, JSON.stringify(w)]; const r = base === 0 ? await this.query('INSERT INTO zook_lighttick_portfolio_work(app_id,user_id,id,account_id,revision,status,lease_until,created_at,payload) VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,$9::jsonb) ON CONFLICT DO NOTHING RETURNING id', args) : await this.query('UPDATE zook_lighttick_portfolio_work SET revision=$5,status=$6,lease_until=$7::timestamptz,payload=$9::jsonb WHERE app_id=$1 AND user_id=$2 AND id=$3 AND account_id=$4 AND revision=$10 AND created_at=$8::timestamptz RETURNING id', [...args, base]); if (!r.rows.length)
        fail(409, "Portfolio work changed."); }
    async recoverable(now: string, limit: number): Promise<PortfolioWork[]> { return (await this.query(`SELECT payload FROM zook_lighttick_portfolio_work WHERE status='queued' OR (status='running' AND lease_until<=$1::timestamptz) ORDER BY created_at,id COLLATE "C" LIMIT $2`, [now, limit])).rows.map(r => r.payload); }
    async saved(o: LightTickOwner, account: string): Promise<SavedPortfolio[]> { const bytes = Number((await this.query('SELECT COALESCE(sum(octet_length(payload::text)),0)::text AS n FROM zook_lighttick_portfolio_saved WHERE app_id=$1 AND user_id=$2 AND account_id=$3', [o.appId, o.userId, account])).rows[0].n); if (bytes > 8 * 1024 * 1024)
        fail(413, "Portfolio saved report collection exceeds 8 MiB."); return (await this.query('SELECT payload FROM zook_lighttick_portfolio_saved WHERE app_id=$1 AND user_id=$2 AND account_id=$3 ORDER BY id COLLATE "C" LIMIT 501', [o.appId, o.userId, account])).rows.map(r => r.payload); }
    async latestSavedValuationAt(o: LightTickOwner, account: string, date: string): Promise<SavedValuation | undefined> {
        const result = await this.query(`SELECT payload FROM zook_lighttick_portfolio_saved
            WHERE app_id=$1 AND user_id=$2 AND account_id=$3 AND kind='valuation'
              AND payload->'output'->>'kind'='valuation' AND (payload->'output'->>'date') COLLATE "C" <= $4
            ORDER BY (payload->'output'->>'date') COLLATE "C" DESC, created_at DESC, id COLLATE "C" DESC
            LIMIT 1`, [o.appId, o.userId, account, date]);
        return result.rows[0]?.payload;
    }
    async publish(o: LightTickOwner, s: SavedPortfolio) { const r = await this.query('INSERT INTO zook_lighttick_portfolio_saved(app_id,user_id,id,account_id,work_id,kind,created_at,payload) VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::jsonb) ON CONFLICT DO NOTHING RETURNING id', [o.appId, o.userId, s.id, s.account_id, s.work_id, s.kind, s.created_at, JSON.stringify(s)]); if (!r.rows.length)
        fail(409, "Portfolio preview already adopted."); }
    async baselineReport(o: LightTickOwner, account: string) { return (await this.query("SELECT payload->'output'->'ledger_report' AS report FROM zook_lighttick_portfolio_saved WHERE app_id=$1 AND user_id=$2 AND account_id=$3 AND kind='baseline' ORDER BY (payload->'output'->'ledger_report'->>'account_revision')::integer DESC LIMIT 1", [o.appId, o.userId, account])).rows[0]?.report ?? null; }
}
