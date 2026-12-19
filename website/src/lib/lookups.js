// Name lookups for ids that list endpoints return bare (team and venue ids on fixtures).
import { useMemo } from 'react';
import { useApi } from './hooks.js';

export function useLookups() {
  const teams = useApi('/franchises');
  const venues = useApi('/venues');
  return useMemo(() => {
    const team = new Map((teams.data?.items || []).map((t) => [t._id, t]));
    const venue = new Map((venues.data?.items || []).map((v) => [v._id, v]));
    return {
      teams: teams.data?.items || [],
      teamName: (id) => team.get(id)?.name || 'Team',
      team: (id) => team.get(id),
      venueName: (id) => venue.get(id)?.name || '',
    };
  }, [teams.data, venues.data]);
}
