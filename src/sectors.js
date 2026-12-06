// SEC SIC code ranges -> sector. Edit to widen or narrow what counts as defense / tech / energy.
const SIC_SECTORS = {
  defense: [[3480, 3489], [3720, 3729], [3760, 3769], [3795, 3795], [3812, 3812]],
  tech: [[3570, 3579], [3661, 3679], [3825, 3829], [4810, 4899], [7370, 7379]],
  energy: [[1220, 1222], [1310, 1389], [2910, 2999], [4610, 4619], [4900, 4949], [5171, 5172]],
};

export function sectorForSic(sic) {
  const n = Number(sic);
  if (!n) return null;
  for (const [sector, ranges] of Object.entries(SIC_SECTORS)) {
    if (ranges.some(([a, b]) => n >= a && n <= b)) return sector;
  }
  return null;
}

// Congressional committee (THOMAS id) -> sectors it oversees.
export const COMMITTEE_SECTORS = {
  HSAS: ['defense'], // House Armed Services
  SSAS: ['defense'], // Senate Armed Services
  HLIG: ['defense', 'tech'], // House Intelligence
  SLIN: ['defense', 'tech'], // Senate Intelligence
  HSHM: ['defense', 'tech'], // House Homeland Security
  SSGA: ['defense', 'tech'], // Senate Homeland Security & Gov Affairs
  HSIF: ['energy', 'tech'], // House Energy & Commerce
  SSCM: ['tech'], // Senate Commerce, Science & Transportation
  HSSY: ['tech', 'energy'], // House Science, Space & Technology
  SSEG: ['energy'], // Senate Energy & Natural Resources
  HSII: ['energy'], // House Natural Resources
  SSEV: ['energy'], // Senate Environment & Public Works
};

export function committeeSectors(ids = []) {
  return [...new Set(ids.flatMap((id) => COMMITTEE_SECTORS[id] || []))];
}
