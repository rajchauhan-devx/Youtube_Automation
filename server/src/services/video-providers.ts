export const videoProviders = ['google-flow', 'google-vids'] as const;
export type VideoProvider = typeof videoProviders[number];

export const videoProviderLabels: Record<VideoProvider, string> = {
  'google-flow': 'Google Flow',
  'google-vids': 'Google Vids',
};
