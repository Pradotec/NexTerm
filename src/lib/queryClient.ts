import { QueryClient } from "@tanstack/react-query";

// The app's single QueryClient. It lives here (rather than inline in main.tsx)
// so that non-React modules — e.g. the out-of-tree terminal sessions in
// features/terminal/session.ts — can read cached data (session options for
// output triggers) without pulling in the React entry point and its side
// effects.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});
