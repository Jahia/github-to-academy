/**
 * The Academy runs as a cluster behind a load balancer: without session
 * affinity, consecutive requests may hit different servers, and JCR cluster
 * synchronization is not instantaneous — a node created by one request may
 * not be visible to the next one yet. Replaying the load balancer's session
 * cookies (e.g. SERVERID, slb_route) keeps all requests of a run on the same
 * server.
 */
export const createStickyFetch = (): typeof fetch => {
  const cookies = new Map<string, string>();

  return async (input, init) => {
    // Resolve the arguments the way fetch does, whatever form they take
    const request = new Request(input, init);

    if (cookies.size > 0) {
      const jar = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      const existing = request.headers.get('cookie');
      request.headers.set('cookie', existing ? `${existing}; ${jar}` : jar);
    }

    const response = await fetch(request);

    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const separator = pair.indexOf('=');
      if (separator > 0) {
        cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
      }
    }

    return response;
  };
};
