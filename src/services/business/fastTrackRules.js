/**
 * Fast Track rules — the client's own reckoning, in one place.
 * ---------------------------------------------------------------------------
 *  - Every PV that lands on a leg is banked, whenever it lands. A member who is
 *    not yet qualified still collects it; it simply cannot match until they are.
 *    (1–13 Dec 2026 a gate dropped PV that arrived before qualifying. The client
 *    reckons with it counted, so the gate was removed — see git history.)
 *  - A member may match once they have one active direct on each side.
 *  - The first match is 2:1 or 1:2 (2:1 is tried first), every later one 1:1.
 *  - Every 3rd closing for the life of the account is withheld (₹0), and the
 *    12th makes the member a Star.
 *  - At most 9 closings per IST day. Past that the weaker leg is flushed and
 *    the power leg carries forward.
 *
 * matching.service.js uses these; test/fastTrackRules.test.js replays the
 * client's own cases through simulateFastTrack so a change that breaks their
 * reckoning fails the tests.
 */
export const UNIT_PV = 1;
export const DAILY_CLOSING_LIMIT = 9;
export const DEDUCTION_EVERY = 3;
export const STAR_AT_CLOSING = 12;

export const isQualifiedForFastTrack = (member) =>
    (member?.leftDirectActive || 0) >= 1 && (member?.rightDirectActive || 0) >= 1;

/** The next match from the PV available, or null if none is possible. */
export const pickMatch = (left, right, isOpening) => {
    if (isOpening) {
        if (left >= 2 * UNIT_PV && right >= UNIT_PV) return { matchedLeft: 2 * UNIT_PV, matchedRight: UNIT_PV };
        if (left >= UNIT_PV && right >= 2 * UNIT_PV) return { matchedLeft: UNIT_PV, matchedRight: 2 * UNIT_PV };
        return null;
    }
    if (left >= UNIT_PV && right >= UNIT_PV) return { matchedLeft: UNIT_PV, matchedRight: UNIT_PV };
    return null;
};

/** closingNo counts from 1 over the member's whole history. */
export const isWithheldClosing = (closingNo) => closingNo % DEDUCTION_EVERY === 0;

const istDay = (t) => new Date(new Date(t).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

/**
 * Pure replay of one member's Fast Track. events: [{ at, side, pv }] in time
 * order; qualifiedAt: when the member first had an active direct on both
 * sides (null if never). Returns the closings and what is left in the buffer.
 */
export const simulateFastTrack = (events, qualifiedAt) => {
    let left = 0, right = 0, closingNo = 0, everMatched = false;
    const perDay = new Map();
    const closings = [], flushes = [];
    for (const e of events) {
        if (e.side === 'left') left += e.pv; else if (e.side === 'right') right += e.pv;
        if (!qualifiedAt || new Date(e.at) < new Date(qualifiedAt)) continue;
        const day = istDay(e.at);
        while (true) {
            const m = pickMatch(left, right, !everMatched);
            if (!m) break;
            if ((perDay.get(day) || 0) >= DAILY_CLOSING_LIMIT) {
                const fl = left < right ? left : 0, fr = right < left ? right : 0;
                if (fl || fr) flushes.push({ at: e.at, left: fl, right: fr });
                left -= fl; right -= fr;
                everMatched = true;
                break;
            }
            left -= m.matchedLeft; right -= m.matchedRight;
            closingNo += 1; everMatched = true;
            perDay.set(day, (perDay.get(day) || 0) + 1);
            closings.push({ at: e.at, no: closingNo, ...m, withheld: isWithheldClosing(closingNo) });
        }
    }
    return { closings, flushes, left, right,
        paid: closings.filter(c => !c.withheld).length, withheld: closings.filter(c => c.withheld).length };
};
