// This experiment uses agentCardBadges to identify the 0.36.0 client.
// The Mesh tab itself has no dependency on badges.
export function isSidebar036(service) {
  return service?.version === '0.36.0' &&
    typeof service.registerTab === 'function' &&
    typeof service.getTab === 'function' &&
    Array.isArray(service.features) &&
    service.features.includes('agentCardBadges') &&
    typeof service.registerAgentCardBadge === 'function'
}
