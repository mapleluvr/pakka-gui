export interface IdentityBinding {
  readonly nodeId?: string;
  readonly personId?: string;
  readonly serverId?: string;
}

export function checkedIdentity(
  binding: IdentityBinding | undefined,
  nodeId: string,
): IdentityBinding | undefined {
  if (binding === undefined) {
    return;
  }
  if (
    !binding ||
    typeof binding !== "object" ||
    (Object.getPrototypeOf(binding) !== Object.prototype &&
      Object.getPrototypeOf(binding) !== null) ||
    Object.keys(binding).some((key) => key !== "personId" && key !== "serverId" && key !== "nodeId")
  ) {
    throw Error("INVALID_INPUT");
  }
  // The native command carries the authoritative nodeId as a separate argument.
  if (binding.nodeId !== undefined && binding.nodeId !== nodeId) throw Error("INVALID_INPUT");
  const result: { personId?: string; serverId?: string } = {};
  for (const key of ["personId", "serverId"] as const) {
    const value = binding[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== "string" || !/^[!-~]{1,256}$/u.test(value)) {
      throw Error("INVALID_INPUT");
    }
    result[key] = value;
  }
  return result;
}
