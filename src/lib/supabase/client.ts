export function createClient() {
  const disabled = "Direct browser database access is disabled; use /api/admin/* endpoints.";
  return {
    from: () => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        single: async () => ({ data: null, error: { message: disabled } }),
        then: (res: any) => Promise.resolve({ data: [], error: null }).then(res),
      };
      return chain;
    },
  };
}
