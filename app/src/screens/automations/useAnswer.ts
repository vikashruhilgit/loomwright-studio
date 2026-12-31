// One GET the page asks for itself: its last good answer, asked again when the kernel comes back.
import { useEffect, useState } from "react";
import type { RoutePath, StudioBridge } from "../../api/contract";

export function useAnswer<T>(api: StudioBridge, path: RoutePath, live: boolean): T | undefined {
  const [answer, setAnswer] = useState<T | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void Promise.resolve(api.request<T>({ method: "GET", path })).then(
      (result) => {
        if (current && result.ok) setAnswer(result.body);
      },
      // No answer: the page claims nothing about it, and asks again once the kernel is back.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [api, path, live]);
  return answer;
}
