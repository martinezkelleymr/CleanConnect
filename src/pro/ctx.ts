// What the pro page hands to its tab views.
export interface ProCtx {
  uid: string;
  say(key: string | null, vars?: Record<string, string | number>): void;
  offline(): boolean;
  refreshStatus(): Promise<void>;
  goTab(tab: 'jobs' | 'hours' | 'profile', focusSel?: string): void;
}
