export function isUserOwnedUnfiledCollection(caseId: string, userId: string) {
    return caseId === `unfiled_${userId}`;
}
