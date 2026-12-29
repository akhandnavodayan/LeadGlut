"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { useEffect, useState } from "react";
import { shouldPrefetchOnConnection } from "../lib/smart-prefetch";

type SmartLinkProps = ComponentProps<typeof Link>;

/**
 * Wraps `next/link` and disables automatic prefetching when the user enables Data Saver
 * or is on a constrained 2G mobile connection.
 */
export function SmartLink({ prefetch, ...props }: SmartLinkProps) {
  const [allowPrefetch, setAllowPrefetch] = useState<SmartLinkProps["prefetch"]>(prefetch);

  useEffect(() => {
    if (prefetch !== undefined) return;
    if (!shouldPrefetchOnConnection()) {
      setAllowPrefetch(false);
    }
  }, [prefetch]);

  return <Link prefetch={allowPrefetch} {...props} />;
}
