import { useEffect, useState } from 'react';
import { liveClient, type LiveSessionState } from './client.ts';

export function useLiveDevice() {
  const [liveState, setLiveState] = useState<LiveSessionState>(() => liveClient.getState());

  useEffect(() => {
    return liveClient.subscribe(setLiveState);
  }, []);

  return {
    liveState,
    client: liveClient,
  };
}
