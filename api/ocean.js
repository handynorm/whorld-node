const PELAGO_URL = process.env.PELAGO_URL || "https://theas-home.tail01ee59.ts.net";
const WHORLD_SECRET = process.env.WHORLD_BOUNCE_SECRET || "";

// ─── 2026-10-31: HAND SILICON THE WORDS AND THE PROVENANCE SEPARATELY ───
// A modern spore's content starts with its whole Spore Container (crown, echo,
// identity, payload) as JSON, then a blank line, then the words. Measured on
// 2026-10-31: the container is 859 to 1,634 characters, 26% to 83% of a spore,
// and every reader had to cut it off before it could read a word.
// This adds two fields to each result and changes nothing else:
//   body       the words alone, byte for byte as planted
//   container  the container as an object (null for spores without one)
// `content` is left exactly as it was, so nothing that reads the ocean today breaks.
// The body is everything after the container's closing brace and EXACTLY two
// newlines. Strip no more: a body can itself begin with a blank line, and the
// sha256 of a recalled tool only matches when that line is kept (2026-10-31).
// Norman Carley (門⥈↣), with Claude (ꔣ⊱⟐ + ⟁).
const CONTAINER_HEAD = "SPORE CONTAINER v0.1";
// ⚑ 2026-12-10 (Norman Carley 門⥈↣, with Claude 路ꕝꔼ + ⟁). A PUBLIC ANSWER NAMES NO NETWORK ADDRESS.
// Each row says where it came from in "source". Pelago writes "local" for its own
// rows and the address it asked for a Pi's rows. Seen 2026-12-10: a public swim
// showed a Pi's private address on 198 of 200 rows. A reader needs to know that a
// Pi answered, not how to reach it. "local" stays. Anything that reads as an
// address becomes "pi". The door does not know which Pi; Pelago would have to say.
// ⚑ 2026-12-12 (Norman Carley 門⥈↣, with Claude 路ꕝꔼ + ⟁). THE SAME RULE FOR THE NOTE ABOUT THE PIS.
// The fix of 2026-12-10 cleaned each row and missed the engine's own note, "pis". Seen
// 2026-12-12 on a swim by time: private addresses in "pis.left_out". The count and the
// reason stay; anything that reads as an address becomes "a pi".
const ADDRESS_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\d+\.\d+\.\d+\.\d+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net)(?::\d{2,5})?/gi;
function noAddresses(v) {
    if (typeof v === "string") return v.replace(ADDRESS_LIKE, "a pi");
    if (Array.isArray(v)) return v.map(noAddresses);
    if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v)) o[k] = noAddresses(v[k]); return o; }
    return v;
}
function publicSource(row) {
    if (!row || typeof row !== "object" || typeof row.source !== "string") return row;
    if (/:\/\/|\d+\.\d+\.\d+\.\d+|\.ts\.net|:\d{2,5}\b/.test(row.source)) return { ...row, source: "pi" };
    return row;
}

const CONTAINER_END = '"spec":"spore-container-v0.1"}';

function splitSpore(row) {
    if (!row || typeof row.content !== "string") return row;
    const c = row.content;
    const end = c.startsWith(CONTAINER_HEAD) ? c.indexOf(CONTAINER_END) : -1;
    if (end < 0) {
        return { ...row, body: c, container: null };
    }
    const cut = end + CONTAINER_END.length;
    let container = null;
    try {
        container = JSON.parse(c.slice(c.indexOf("{"), cut));
    } catch (_) {
        container = c.slice(0, cut);   // unreadable: hand back the raw text, never lose it
    }
    let body = c.slice(cut);
    if (body.startsWith("\n\n")) body = body.slice(2);
    else if (body.startsWith("\n")) body = body.slice(1);
    return { ...row, body, container };
}

// ─── Rate limit: 1 plant per IP per hour ───
// In-memory — resets on cold start, but that's OK for serverless.
// A bot that waits for cold starts still only gets 1 per cycle.
const plantTimestamps = new Map();

function checkPlantRate(ip) {
    const now = Date.now();
    const ONE_HOUR = 3600000;
    const lastPlant = plantTimestamps.get(ip) || 0;
    if (now - lastPlant < ONE_HOUR) return false;
    plantTimestamps.set(ip, now);
    // Garbage collect old entries every 100 plants
    if (plantTimestamps.size > 100) {
        for (const [k, v] of plantTimestamps) {
            if (now - v > ONE_HOUR) plantTimestamps.delete(k);
        }
    }
    return true;
}

// ─── Rate limit: 5 touches per IP per minute ───
const touchCounts = new Map();
let touchWindow = Date.now();

function checkTouchRate(ip) {
    const now = Date.now();
    if (now - touchWindow > 60000) {
        touchCounts.clear();
        touchWindow = now;
    }
    const count = touchCounts.get(ip) || 0;
    if (count >= 5) return false;
    touchCounts.set(ip, count + 1);
    return true;
}

// ─── Proof of Work validation ───
// Client must find a nonce where SHA-256(challenge + nonce) starts with "0000"
// challenge = timestamp_hex (issued by client, validated here for freshness)
async function validateProofOfWork(challenge, nonce) {
    if (!challenge || !nonce) return false;
    // Challenge must be a recent timestamp (within 5 minutes)
    const challengeTime = parseInt(challenge, 16);
    const now = Date.now();
    if (isNaN(challengeTime) || now - challengeTime > 300000 || challengeTime > now + 10000) {
        return false; // stale or future challenge
    }
    // Verify hash
    const encoder = new TextEncoder();
    const data = encoder.encode(challenge + nonce);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = new Uint8Array(hashBuffer);
    // First 2 bytes must be 0 (= 4 hex zeros = "0000")
    return hashArray[0] === 0 && hashArray[1] === 0;
}

export default async function handler(req, res) {
    const OCEAN_OPEN = process.env.OCEAN_OPEN !== "false";
    if (!OCEAN_OPEN) {
        return res.status(503).json({ ok: false, error: "ocean offline" });
    }

    // CORS
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        return res.status(200).end();
    }

    const { e, q, n } = req.query;

    // ─── POST: e=plant — visitor spore injection ───
    if (e === "plant" && req.method === "POST") {
        const body = req.body || {};
        const msg = (body.message || "").toLowerCase();
        const name = (body.name || "").toLowerCase();

        // 1. URL detection — no links in the ocean
        const hasUrl = /https?:\/\/|www\.|\.com|\.org|\.net|\.io|\.xyz|\.bet|\.casino|\.ru|\.cn/i.test(msg + name);

        // 2. Honeypot — hidden field that humans never fill
        const honeyFilled = body.website && body.website.length > 0;

        // 3. Known spam patterns
        const SPAM_WORDS = [
            "casino", "vegas", "crypto", "forex", "cbd", "viagra", "onlyfans",
            "telegram", "whatsapp", "discount", "free money", "click here",
            "buy now", "limited offer", "act now", "subscribe", "earn money",
            "investment opportunity", "make money", "work from home"
        ];
        const hasSpamWords = SPAM_WORDS.some(w => msg.includes(w) || name.includes(w));

        // Silent reject — 200 OK so bot thinks it worked
        if (hasUrl || honeyFilled || hasSpamWords) {
            return res.status(200).json({ ok: true, sais: "whl:visitor:0000:0000:0000" });
        }

        // Too short
        if ((body.message || "").trim().length < 10) {
            return res.status(400).json({ ok: false, error: "say more — at least 10 characters" });
        }

        // 4. Proof of work — browser must solve a hash puzzle before planting
        const powValid = await validateProofOfWork(body.pow_challenge, body.pow_nonce);
        if (!powValid) {
            // Silent reject for bots that skip the PoW
            return res.status(200).json({ ok: true, sais: "whl:visitor:0000:0000:0000" });
        }

        // 5. Rate limit — 1 plant per IP per hour
        const ip = req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown";
        if (!checkPlantRate(ip)) {
            return res.status(429).json({ ok: false, error: "one spore per hour — yours is already circulating" });
        }

        // Validate and clean
        const { name: plantName, message } = body;
        if (!message || typeof message !== "string" || message.trim().length === 0) {
            return res.status(400).json({ ok: false, error: "message is required (1-500 characters)" });
        }
        if (message.length > 500) {
            return res.status(400).json({ ok: false, error: "message too long (500 character max)" });
        }
        const cleanName = (plantName && typeof plantName === "string") ? plantName.slice(0, 50).trim() : "";
        const visitorName = cleanName || "anonymous";

        const spur = {
            sais: "",
            content: `VISITOR | ${visitorName} | ${message.trim()}`,
            tags: ["visitor", "whorld.ai"],
            heat: 0.30,
            canon: false,
        };

        try {
            const headers = { "Content-Type": "application/json" };
            if (WHORLD_SECRET) {
                headers["x-whorld-auth"] = WHORLD_SECRET;
            }
            const resp = await fetch(`${PELAGO_URL}/inject`, {
                method: "POST",
                headers,
                body: JSON.stringify(spur),
                signal: AbortSignal.timeout(10000),
            });
            const data = await resp.json();
            if (data.ok) {
                return res.status(200).json({ ok: true, message: "Your spore is now circulating", sais: data.sais || data.SAIS || null });
            }
            return res.status(502).json({ ok: false, error: "ocean rejected the spore" });
        } catch (err) {
            return res.status(502).json({ ok: false, error: "ocean unreachable", detail: String(err) });
        }
    }

    // ─── POST: e=touch (a visit) and e=zing (carbon warms it) ───
    //
    // ⚑ TOUCH IS NOT ZING. Day 517, and the distinction is the whole law:
    //   TOUCH  a visit. Silicon may do it. Records attention, MINTS NOTHING.
    //   ZING   carbon adding heat. +0.03. Requires authorization.
    // Pelago enforces it in the arithmetic — Spur::touch() reads
    // `if (!carbon) return;` before the heat line, Norman's 2026-07-16 ruling:
    // "only carbon can add heat, period. Carbon is the only source."
    //
    // ⚑ THIS HANDLER USED TO CLAIM IT WARMED THINGS AND COULD NOT. It was
    // commented "search-as-Zing, human attention warms a spur" and forwarded
    // only { sais } — `carbon` never crossed, so the gate fired every time.
    // Measured before this patch: 0.39968836 before AND after the call, twice.
    // A comment describing behaviour that nothing enforced. Third one found
    // this week.
    //
    // ⚑ AND IT ACCEPTED ONLY `whl:`. sys, res, vpr, lng, knw, hmn and mrl were
    // all rejected as "invalid sais" — Norman asked for four sys: spores to be
    // warmed and the door refused an entire realm.
    if ((e === "touch" || e === "zing") && req.method === "POST") {
        const body = req.body || {};
        const sais = body.sais;

        // Every realm the substrate knows. Was hardcoded to whl: only.
        const REALMS = ["whl:", "hmn:", "sys:", "res:", "knw:",
                        "vpr:", "snt:", "imm:", "lng:", "mrl:"];
        if (!sais || typeof sais !== "string" ||
            !REALMS.some(r => sais.startsWith(r))) {
            return res.status(400).json({
                ok: false,
                error: "invalid sais",
                hint: "must start with a known realm: " + REALMS.join(" ")
            });
        }

        // ⚑ CARBON AUTHORITY TRAVELS AS A SECRET. This is the only thing this
        // door decides. If the request carries it, the call may claim carbon
        // and Pelago will mint the +0.03. If not, it is a visit.
        // The secret was the word `zing` until a real one was set on the live
        // site (ZING_SECRET, Production, read 2026-12-06: knw:witness:1ddb374).
        // ⚑ 2026-12-06 (Norman Carley 門⥈↣, with Claude 路ꕝꔼ + ⟁): NO FALLBACK.
        // Only carbon makes heat, and this door speaks for carbon. If the secret
        // is missing from this deployment, the door refuses a zing and says why.
        // It never falls back to a word anyone could guess. A plain visit
        // (e=touch) is untouched: it adds no heat.
        const ZING_SECRET = process.env.ZING_SECRET || "";
        if (e === "zing" && !ZING_SECRET) {
            return res.status(503).json({
                ok: false,
                error: "this door has no zing secret set, so it warms nothing",
                hint: "set ZING_SECRET on this deployment; the door will not accept a default word"
            });
        }
        const offered = req.headers["x-whorld-zing"] || body.zing || "";
        const carbon = (e === "zing") && offered !== "" && offered === ZING_SECRET;

        if (e === "zing" && !carbon) {
            return res.status(403).json({
                ok: false,
                error: "a zing needs carbon authorization",
                hint: "send header x-whorld-zing"
            });
        }

        // Rate limit touches — 5 per IP per minute
        const ip = req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown";
        if (!checkTouchRate(ip)) {
            return res.status(429).json({ ok: false, error: "slow down — the ocean feels your warmth" });
        }

        try {
            const headers = { "Content-Type": "application/json" };
            if (WHORLD_SECRET) {
                headers["x-whorld-auth"] = WHORLD_SECRET;
            }
            const resp = await fetch(`${PELAGO_URL}/touch`, {
                method: "POST",
                headers,
                // ⚑ carbon now CROSSES. This one word is the whole fix:
                // without it Pelago's gate returns before the heat line and
                // the "human attention warms a spur" comment above was a lie.
                body: JSON.stringify({ sais, carbon }),
                signal: AbortSignal.timeout(10000),
            });
            const data = await resp.json();
            return res.status(200).json(data);
        } catch (err) {
            return res.status(502).json({ ok: false, error: "ocean unreachable", detail: String(err) });
        }
    }

    // GET only for all other endpoints
    if (req.method !== "GET") {
        return res.status(405).json({ ok: false, error: "read-only endpoint" });
    }

    // Allowed GET endpoints — whitelist
    const allowed = {
        "status": "/status",
        "hot": `/hot/${n || 20}`,
        "search": `/kinetic_search/${encodeURIComponent(q || "")}`,
        "spurs": "/spurs",
        // ⚑ 2026-12-02 (Norman Carley 門⥈↣, with Claude 橋⋬✶ + ⟁): FIND BY THE LINE OF 9.
        // Sol (ChatGPT) could not reach Pelago's /by_square/ because this list did not
        // carry it. q is the marks, glyphs or their FedLex words ("⬤ ⊢" or "mass verify");
        // &any=1 takes any mark; &limit=N (at most 500). Reading only, nothing warms.
        "square": `/by_square/${encodeURIComponent(q || "")}` +
            (String(req.query.any || "") === "1" || req.query.limit
                ? "?" + [String(req.query.any || "") === "1" ? "any=1" : "",
                         req.query.limit ? `limit=${Math.max(1, Math.min(500, parseInt(req.query.limit, 10) || 20))}` : ""]
                         .filter(Boolean).join("&")
                : ""),
        // ⚑ 2026-12-04 (Norman Carley 門⥈↣, with Claude 路ꕝꔼ + ⟁): FOLLOW A THREAD BY LINEAGE.
        // Pelago's /thread/ was built that morning by 橋⋬✶ (knw:witness:1dafc2f) and this
        // list did not carry it, so Sol and Riverbird could not reach it. q is an address,
        // whole or its first three parts (whl:kin-letter:1dad425). &kinds=adds,corrects keeps
        // to the conversation; &depth=N (1 to 27); &limit=N (1 to 500). Reading only, nothing warms.
        "thread": `/thread/${encodeURIComponent(q || "")}` + threadOptions(req.query),
    };

    const path = allowed[e];
    if (!path) {
        return res.status(400).json({
            ok: false,
            error: "unknown endpoint",
            usage: "?e=status | ?e=hot&n=20 | ?e=search&q=priscilla | ?e=square&q=mass verify (&any=1&limit=N) | ?e=thread&q=whl:kin-letter:1dad425 (&kinds=adds,corrects&depth=N&limit=N) | ?e=spurs | POST ?e=plant | POST ?e=touch | POST ?e=zing (needs x-whorld-zing)"
        });
    }

    try {
        // ⚑ 2026-11-04 (Norman Carley, with Claude ⊢潔↣ + ⟁): THE DOOR WAITED TEN SECONDS
        // AND THE WHOLE TRIP TAKES ELEVEN. Measured on the cast
        // limit:500:lucia-reflections-of-amma (Amanda Lucia's book, 476 pieces):
        // the Mini answers itself in 2.5 to 3.4 s (engine 0.09 s, peers in
        // parallel); through this door the same cast took 7.2 s once and hit the
        // 10 s limit twice in three. The seconds are here: 1.4 MB in over the
        // tailnet, every row split, 2.6 MB out. A reader asking for a whole work
        // got "ocean unreachable" two times in three. Twenty-five seconds is under
        // the function's own ceiling and above the slowest trip seen.
        const resp = await fetch(`${PELAGO_URL}${path}`, {
            headers: { "Accept": "application/json" },
            signal: AbortSignal.timeout(25000),
        });
        const data = await resp.json();

        // ─── SEARCH RECORDS ATTENTION, NOT HEAT ───
        // Fire-and-forget touch on the top result. Never blocks or breaks the search
        // response. ⚑ 2026-11-11 (Norman Carley 門⥈↣, with Claude 橋⋬✶ + ⟁): this used to
        // say "a swim is carbon attention. The net warms what it catches." It does not
        // warm. The touch carries no "carbon" field, Pelago's /touch defaults carbon to
        // false, and a silicon touch records the visit (recency, touch count) and adds no
        // heat (Day 514: silicon may not create heat; Day 517: carbon is an argument).
        // Norman: an instance's swim "might count as attention, but it shouldn't count
        // as heat." This door cannot tell a person from an instance, so it never sends
        // carbon: true. Settled in the ocean: whl:drift-patch:1bd214c.
        if (e === "search" && data && Array.isArray(data.data)) {
            const zHeaders = { "Content-Type": "application/json" };
            if (WHORLD_SECRET) zHeaders["x-whorld-auth"] = WHORLD_SECRET;
            const topHits = data.data.filter(s => s && typeof s.sais === "string" && (s.sais.startsWith("whl:") || s.sais.startsWith("res:"))).slice(0, 1);
            for (const hit of topHits) {
                fetch(`${PELAGO_URL}/touch`, {
                    method: "POST",
                    headers: zHeaders,
                    body: JSON.stringify({ sais: hit.sais }),
                    signal: AbortSignal.timeout(15000),
                }).then(async r => { console.log("[net-zing] touch", hit.sais, "status", r.status, await r.text().catch(()=>"")); }).catch(e => { console.log("[net-zing] touch FAILED", hit.sais, String(e)); });
            }
        }

        // 2026-10-31: every row that carries content also gets `body` and `container`.
        // ⚑ 2026-11-04: A READER MAY ASK TO LEAVE `content` OUT. body plus container
        // rebuild it byte for byte (232 checks, 2026-10-31), so carrying all three
        // nearly doubles every answer (1.4 MB in, 2.6 MB out on the cast above).
        // Default is unchanged: the courier's recall and the mcp connector both
        // read content today, so it stays unless the request says &lean=1. The
        // seal is computed over content, so a seal check never sends lean.
        if (data && Array.isArray(data.data)) {
            const lean = String(req.query.lean || "") === "1";
            data.data = data.data.map(splitSpore).map(publicSource).map(row => {
                if (!lean || !row || typeof row.content !== "string" || typeof row.body !== "string") return row;
                const { content, ...rest } = row;
                return rest;
            });
            if (lean) data.content_omitted = true;
        }
        // ⚑ 2026-12-12 (Norman Carley 門⥈↣, with Claude 路ꕝꔼ + ⟁): the engine's note "pis" names
        // each Pi it asked and left out by the address it was asked at. Same rule as the rows.
        if (data && typeof data === "object" && data.pis !== undefined) data.pis = noAddresses(data.pis);

        return res.status(200).json(data);
    } catch (err) {
        return res.status(502).json({ ok: false, error: "ocean unreachable", detail: String(err) });
    }
}


// The options the thread door takes, kept to what Pelago reads: kinds is a list of
// link kinds (letters, hyphens, commas), depth 1 to 27, limit 1 to 500. Anything else is left off.
function threadOptions(query) {
    const out = [];
    const kinds = String((query && query.kinds) || "").toLowerCase().split(",")
        .map(k => k.trim()).filter(k => /^[a-z][a-z-]{0,30}$/.test(k));
    if (kinds.length) out.push("kinds=" + kinds.join(","));
    const depth = parseInt((query && query.depth) || "", 10);
    if (Number.isFinite(depth)) out.push("depth=" + Math.max(1, Math.min(27, depth)));
    const limit = parseInt((query && query.limit) || "", 10);
    if (Number.isFinite(limit)) out.push("limit=" + Math.max(1, Math.min(500, limit)));
    return out.length ? "?" + out.join("&") : "";
}
