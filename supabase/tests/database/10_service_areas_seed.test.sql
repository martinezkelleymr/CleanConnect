-- F2: the full Census 2020 ZCTA list (migration 20261210100500_service_areas_seed.sql) and its fixtures.
begin;
select plan(9);
select is((select count(*) from public.service_areas), 189::bigint, 'service_areas holds the 189 ZCTAs');
select is((select count(*) from public.service_areas where county = 'miami_dade'), 81::bigint, '81 Miami-Dade ZIPs');
select is((select count(*) from public.service_areas where county = 'broward'), 55::bigint, '55 Broward ZIPs');
select is((select count(*) from public.service_areas where county = 'palm_beach'), 53::bigint, '53 Palm Beach ZIPs');
select is((select count(*) from public.service_areas where zip in ('33101', '33131', '33139', '33140', '33301', '33304', '33401', '33432')), 8::bigint, 'the 8 fixture ZIPs are present');
select results_eq($$select county, city from public.service_areas where zip in ('33139', '33304', '33432') order by zip$$,
  $$values ('miami_dade'::text, 'Miami Beach'::text), ('broward', 'Fort Lauderdale'), ('palm_beach', 'Boca Raton')$$, 'fixture counties and cities agree with the Census data');
select is((select count(*) from public.service_areas where zip !~ '^[0-9]{5}$' or char_length(city) not between 1 and 60), 0::bigint, 'every row is a 5-digit ZIP with a city of 1 to 60 characters');
select is((select count(*) from public.service_areas where zip like '33%' and county = 'palm_beach' and zip like '330%'), 0::bigint, 'no 330xx ZIP is filed under Palm Beach (spot check of the county rule)');
select is((select county from public.service_areas where zip = '33480'), 'palm_beach', 'Palm Beach (33480) is in palm_beach');
select * from finish();
rollback;
