function cached<T>(seconds: number, load: () => Promise<T>) {
  let current: { value: T; expires: number } | undefined;
  let pending: Promise<T> | undefined;
  return async () => {
    if (current && Date.now() < current.expires) {
      return current.value;
    }
    pending ??= load()
      .then((value) => {
        current = { value, expires: Date.now() + seconds * 1000 };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
export function jsonRoute(seconds: number, load: () => Promise<unknown>) {
  const get = cached(seconds, load);
  return async () => {
    try {
      return Response.json(await get(), { headers: { "Cache-Control": `public, max-age=${seconds}` } });
    } catch (error) {
      const { message, code } = error as NodeJS.ErrnoException;
      console.error("could not load data:", message || code);
      return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  };
}
