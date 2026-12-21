// A repo under a GitHub account or organization the person chose is read from
// GitHub with it, so its folder on this computer need not be chosen as well.
// No Node imports: the screen and the core share it.
export function coveredBy<T extends { owner?: string }>(identity: string | undefined, owners: T[]): T | undefined {
  return identity ? owners.find((o) => !!o.owner && identity.startsWith(`${o.owner}/`)) : undefined;
}
