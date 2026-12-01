/**
 * Built-in list of major business-travel cities, so city pickers show
 * suggestions instantly (and still work if the live region search is slow or
 * unavailable). [city, region/country]
 *
 * Policies store the plain city name ("Austin"): policy matching compares the
 * name against booking / expense locations, so the region is display-only.
 */
export const MAJOR_CITIES: ReadonlyArray<readonly [string, string]> = [
  // United States
  ['New York', 'NY, United States'],
  ['San Francisco', 'CA, United States'],
  ['Los Angeles', 'CA, United States'],
  ['Chicago', 'IL, United States'],
  ['Houston', 'TX, United States'],
  ['Phoenix', 'AZ, United States'],
  ['Philadelphia', 'PA, United States'],
  ['Dallas', 'TX, United States'],
  ['Austin', 'TX, United States'],
  ['San Diego', 'CA, United States'],
  ['San Jose', 'CA, United States'],
  ['San Antonio', 'TX, United States'],
  ['Seattle', 'WA, United States'],
  ['Denver', 'CO, United States'],
  ['Washington', 'DC, United States'],
  ['Boston', 'MA, United States'],
  ['Nashville', 'TN, United States'],
  ['Atlanta', 'GA, United States'],
  ['Miami', 'FL, United States'],
  ['Orlando', 'FL, United States'],
  ['Tampa', 'FL, United States'],
  ['Las Vegas', 'NV, United States'],
  ['Portland', 'OR, United States'],
  ['Salt Lake City', 'UT, United States'],
  ['Minneapolis', 'MN, United States'],
  ['Detroit', 'MI, United States'],
  ['Charlotte', 'NC, United States'],
  ['Raleigh', 'NC, United States'],
  ['Pittsburgh', 'PA, United States'],
  ['Baltimore', 'MD, United States'],
  ['St. Louis', 'MO, United States'],
  ['Kansas City', 'MO, United States'],
  ['Indianapolis', 'IN, United States'],
  ['Columbus', 'OH, United States'],
  ['Cleveland', 'OH, United States'],
  ['Cincinnati', 'OH, United States'],
  ['New Orleans', 'LA, United States'],
  ['Sacramento', 'CA, United States'],
  ['Oakland', 'CA, United States'],
  ['Palo Alto', 'CA, United States'],
  ['Honolulu', 'HI, United States'],
  ['Anchorage', 'AK, United States'],
  ['Scottsdale', 'AZ, United States'],
  ['Boulder', 'CO, United States'],
  ['Fort Lauderdale', 'FL, United States'],
  ['Jacksonville', 'FL, United States'],
  ['Milwaukee', 'WI, United States'],
  ['Albuquerque', 'NM, United States'],
  ['Oklahoma City', 'OK, United States'],
  ['Louisville', 'KY, United States'],
  ['Richmond', 'VA, United States'],
  ['Hartford', 'CT, United States'],
  ['Providence', 'RI, United States'],
  ['Newark', 'NJ, United States'],
  ['Jersey City', 'NJ, United States'],
  ['Lakeway', 'TX, United States'],
  // Canada & Mexico
  ['Toronto', 'ON, Canada'],
  ['Vancouver', 'BC, Canada'],
  ['Montreal', 'QC, Canada'],
  ['Calgary', 'AB, Canada'],
  ['Ottawa', 'ON, Canada'],
  ['Mexico City', 'Mexico'],
  ['Guadalajara', 'Mexico'],
  ['Monterrey', 'Mexico'],
  ['Cancun', 'Mexico'],
  // Latin America
  ['São Paulo', 'Brazil'],
  ['Rio de Janeiro', 'Brazil'],
  ['Buenos Aires', 'Argentina'],
  ['Santiago', 'Chile'],
  ['Bogotá', 'Colombia'],
  ['Lima', 'Peru'],
  ['Panama City', 'Panama'],
  ['San Juan', 'Puerto Rico'],
  // Europe
  ['London', 'United Kingdom'],
  ['Manchester', 'United Kingdom'],
  ['Edinburgh', 'United Kingdom'],
  ['Dublin', 'Ireland'],
  ['Paris', 'France'],
  ['Nice', 'France'],
  ['Berlin', 'Germany'],
  ['Munich', 'Germany'],
  ['Frankfurt', 'Germany'],
  ['Hamburg', 'Germany'],
  ['Amsterdam', 'Netherlands'],
  ['Brussels', 'Belgium'],
  ['Zurich', 'Switzerland'],
  ['Geneva', 'Switzerland'],
  ['Vienna', 'Austria'],
  ['Milan', 'Italy'],
  ['Rome', 'Italy'],
  ['Madrid', 'Spain'],
  ['Barcelona', 'Spain'],
  ['Lisbon', 'Portugal'],
  ['Copenhagen', 'Denmark'],
  ['Stockholm', 'Sweden'],
  ['Oslo', 'Norway'],
  ['Helsinki', 'Finland'],
  ['Warsaw', 'Poland'],
  ['Prague', 'Czechia'],
  ['Budapest', 'Hungary'],
  ['Athens', 'Greece'],
  ['Istanbul', 'Türkiye'],
  ['Reykjavik', 'Iceland'],
  // Middle East & Africa
  ['Dubai', 'United Arab Emirates'],
  ['Abu Dhabi', 'United Arab Emirates'],
  ['Doha', 'Qatar'],
  ['Riyadh', 'Saudi Arabia'],
  ['Tel Aviv', 'Israel'],
  ['Cairo', 'Egypt'],
  ['Johannesburg', 'South Africa'],
  ['Cape Town', 'South Africa'],
  ['Nairobi', 'Kenya'],
  ['Lagos', 'Nigeria'],
  // Asia-Pacific
  ['Tokyo', 'Japan'],
  ['Osaka', 'Japan'],
  ['Seoul', 'South Korea'],
  ['Beijing', 'China'],
  ['Shanghai', 'China'],
  ['Shenzhen', 'China'],
  ['Hong Kong', 'China'],
  ['Taipei', 'Taiwan'],
  ['Singapore', 'Singapore'],
  ['Bangkok', 'Thailand'],
  ['Kuala Lumpur', 'Malaysia'],
  ['Jakarta', 'Indonesia'],
  ['Manila', 'Philippines'],
  ['Ho Chi Minh City', 'Vietnam'],
  ['Mumbai', 'India'],
  ['Delhi', 'India'],
  ['Bengaluru', 'India'],
  ['Hyderabad', 'India'],
  ['Sydney', 'Australia'],
  ['Melbourne', 'Australia'],
  ['Brisbane', 'Australia'],
  ['Perth', 'Australia'],
  ['Auckland', 'New Zealand'],
];

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

/** Local city matches: prefix matches first, then word / substring matches. */
export function matchCities(query: string, limit = 8): { city: string; region: string }[] {
  const q = fold(query);
  if (!q) return [];
  const scored: { city: string; region: string; score: number; i: number }[] = [];
  for (const [i, [city, region]] of MAJOR_CITIES.entries()) {
    const c = fold(city);
    const score = c.startsWith(q)
      ? 3
      : c.split(/[\s.-]+/).some((w) => w.startsWith(q))
        ? 2
        : c.includes(q) || fold(region).startsWith(q)
          ? 1
          : 0;
    if (score) scored.push({ city, region, score, i });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map(({ city, region }) => ({ city, region }));
}

export const sameCity = (a: string, b: string) => fold(a) === fold(b);
