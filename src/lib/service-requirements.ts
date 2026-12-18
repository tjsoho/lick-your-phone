/**
 * "THIS SERVICE NEEDS ANOTHER ONE", IN ONE PLACE.
 *
 * A service can be ticked "Requires other service". On its own that tick used
 * to mean "any other service will do". Sofia asked to say which: "one option
 * is 'requires other services' but then it doesn't let me add which other
 * service it requires." So a service can now also name the services it needs,
 * and the client must have at least one of them chosen.
 *
 *   - Ticked, with services named: at least one of the named services must
 *     be chosen.
 *   - Ticked, nothing named: the old rule, unchanged. Any other chosen
 *     service counts, as long as it does not itself need another one.
 *   - Not ticked: no rule. Anything named is ignored.
 *
 * The portal slide, the basket and the signing action all call these, so the
 * client is never told one thing and held to another.
 */

export type RequirementService = {
  id: string;
  name?: string;
  requires_other_service?: boolean | null;
  required_service_ids?: string[] | null;
};

/** The services this one names as needed, if it has a rule and names any. */
export function namedRequirements(service: RequirementService): string[] {
  if (!service.requires_other_service) return [];
  return (service.required_service_ids ?? []).filter((id) => id !== service.id);
}

/** Whether `service` may be chosen alongside the services in `chosenIds`. */
export function requirementMet(
  service: RequirementService,
  chosenIds: readonly string[],
  serviceMap: Record<string, RequirementService | undefined>,
): boolean {
  if (!service.requires_other_service) return true;

  const named = namedRequirements(service);
  if (named.length > 0) {
    return named.some((id) => chosenIds.includes(id));
  }

  return chosenIds.some((id) => {
    if (id === service.id) return false;
    const other = serviceMap[id];
    return !!other && !other.requires_other_service;
  });
}

/**
 * Drops every chosen service whose rule is no longer met, repeating until
 * nothing else falls out: removing one service can strand another that only
 * needed the first.
 */
export function pruneUnmetRequirements<T extends { serviceId: string }>(
  selections: T[],
  serviceMap: Record<string, RequirementService | undefined>,
): T[] {
  let current = selections;
  for (;;) {
    const ids = current.map((s) => s.serviceId);
    const next = current.filter((sel) => {
      const svc = serviceMap[sel.serviceId];
      return !!svc && requirementMet(svc, ids, serviceMap);
    });
    if (next.length === current.length) return next;
    current = next;
  }
}

/** "A", "A or B", "A, B or C": the named services, the way a person says it. */
export function joinWithOr(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/** The names of the services this one needs, for the note on the slide. */
export function requiredServiceNames(
  service: RequirementService,
  serviceMap: Record<string, RequirementService | undefined>,
): string[] {
  return namedRequirements(service)
    .map((id) => serviceMap[id]?.name)
    .filter((name): name is string => !!name);
}
