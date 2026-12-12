/**
 * Which PV reaches a member's Fast Track matching buffer.
 * ---------------------------------------------------------------------------
 * A member qualifies with one active direct on each side. Two rules:
 *
 *  1. Once qualified, every PV that lands on either leg is banked.
 *
 *  2. Before that, only the member's OWN first active direct on a side is
 *     banked. Qualifying takes two directs and one of them is always active
 *     first, so without this the direct that makes qualification possible would
 *     never count, and the opening 2:1 / 1:2 could never be made from the
 *     member's own two directs plus one more. Everything else that arrives
 *     before qualification (spillover, a second direct on the same side, the
 *     directs' own teams) is forfeited, so a backlog built up while unqualified
 *     cannot pay out in one go the moment the member qualifies.
 *
 * Kept pure (no database) so the rule can be tested on its own — see
 * test/fastTrackBanking.test.js. Called by mlmService.propagateBVUpTree.
 *
 * The direct counts are read AFTER handleUserActivation has run, which the
 * sale flow guarantees (it activates, then propagates). So when the source is
 * the member's first active direct on a side, that side's count is exactly 1.
 */
export const isQualifiedForFastTrack = (member) =>
    (member?.leftDirectActive || 0) >= 1 && (member?.rightDirectActive || 0) >= 1;

export const shouldBankFastTrackPV = ({ member, side, source, transactionType }) => {
    if (isQualifiedForFastTrack(member)) return true;
    if (side !== 'left' && side !== 'right') return false;

    const isOwnDirect = !!source && !!member && source.sponsorId === member.memberId;
    const isActivation = transactionType === 'first-purchase';
    const activeDirectsOnSide = side === 'left'
        ? (member.leftDirectActive || 0)
        : (member.rightDirectActive || 0);

    return isOwnDirect && isActivation && activeDirectsOnSide === 1;
};
