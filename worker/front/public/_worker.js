// The public address. It passes everything on to the real thing in worker/index.ts.
export default {
  fetch: (request, env) => env.NODD.fetch(request),
};
