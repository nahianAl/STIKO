'use client';

import { AuthClientProvider } from '@/lib/authClient';
import type { AuthProviderName } from '@/lib/authProvider';
import AnalyticsProvider from '@/components/analytics/AnalyticsProvider';
import DeadTabReporter from '@/components/DeadTabReporter';
import WalkthroughProvider from '@/components/walkthrough/WalkthroughProvider';

export default function Providers({
  provider,
  children,
}: {
  provider: AuthProviderName;
  children: React.ReactNode;
}) {
  return (
    <AuthClientProvider provider={provider}>
      <AnalyticsProvider>
        <WalkthroughProvider>{children}</WalkthroughProvider>
      </AnalyticsProvider>
      <DeadTabReporter />
    </AuthClientProvider>
  );
}
