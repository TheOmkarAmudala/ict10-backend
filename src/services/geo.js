'use strict';
const { col } = require('../db');

/** Server-side district → hub → franchise lookup for a season, honouring effective dates and priority. */
async function resolveMapping(seasonId, districtId, at = new Date()) {
  const candidates = await col('territory_mappings').find({ seasonId, districtId, status: 'approved' }, { sort: { priority: 1, effectiveFrom: -1 } });
  const active = candidates.find((m) => new Date(m.effectiveFrom) <= at && (!m.effectiveTo || new Date(m.effectiveTo) >= at));
  const district = await col('geo_districts').findOne({ _id: districtId });
  if (!active) {
    return { status: 'allocation_pending', districtId, reason: `No active team mapping for ${district ? district.name : 'this district'} yet. The registration team will allocate it.` };
  }
  const [hub, franchise] = await Promise.all([
    col('geo_hubs').findOne({ _id: active.hubId }),
    col('franchises').findOne({ _id: active.franchiseId }),
  ]);
  return {
    status: 'mapped', mappingId: active._id, districtId, hubId: active.hubId, franchiseId: active.franchiseId,
    hubName: hub && hub.name, franchiseName: franchise && franchise.name,
    reason: `${district ? district.name : 'This district'} is in the ${hub ? hub.name : ''} hub, which is ${franchise ? franchise.name : 'the mapped team'}'s territory (effective from ${new Date(active.effectiveFrom).toISOString().slice(0, 10)}).`,
  };
}

module.exports = { resolveMapping };
