// --- Imports (ESM) ---
import mapboxgl from 'https://cdn.jsdelivr.net/npm/mapbox-gl@2.15.0/+esm';
import * as d3 from 'https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm';
import * as turf from 'https://cdn.jsdelivr.net/npm/@turf/turf@6/+esm';

// --- Map init ---
mapboxgl.accessToken = 'pk.eyJ1Ijoic2VsaW5haGFuIiwiYSI6ImNtaHo4NHl1YjBtOXIyam9xY3p5NndkMXEifQ.Q0pLuXPZGsIooqwWbxUT3A';

const map = new mapboxgl.Map({
  container: 'map',
  style: 'mapbox://styles/mapbox/light-v11',
  center: [-71.0589, 42.3601],
  zoom: 11
});
map.addControl(new mapboxgl.NavigationControl(), 'top-right');

// --- Global variables for time buckets ---
let departuresByMinute = Array.from({ length: 1440 }, () => []);
let arrivalsByMinute = Array.from({ length: 1440 }, () => []);

// --- Helper function: Get pixel coordinates from lat/lon ---
function getCoords(station) {
  const point = new mapboxgl.LngLat(+station.lon, +station.lat);
  const { x, y } = map.project(point);
  return { cx: x, cy: y };
}

// --- Helper function: Convert minutes to time string ---
function formatTime(minutes) {
  const date = new Date(0, 0, 0, 0, minutes);
  return date.toLocaleString('en-US', { timeStyle: 'short' });
}

// --- Helper function: Get minutes since midnight from Date ---
function minutesSinceMidnight(date) {
  return date.getHours() * 60 + date.getMinutes();
}

// --- Helper function: Filter trips by minute efficiently ---
function filterByMinute(tripsByMinute, minute) {
  if (minute === -1) {
    return tripsByMinute.flat();
  }
  
  let minMinute = (minute - 60 + 1440) % 1440;
  let maxMinute = (minute + 60) % 1440;
  
  if (minMinute > maxMinute) {
    let beforeMidnight = tripsByMinute.slice(minMinute);
    let afterMidnight = tripsByMinute.slice(0, maxMinute);
    return beforeMidnight.concat(afterMidnight).flat();
  } else {
    return tripsByMinute.slice(minMinute, maxMinute).flat();
  }
}

// --- Helper function: Compute station traffic ---
function computeStationTraffic(stations, timeFilter = -1) {
  const departures = d3.rollup(
    filterByMinute(departuresByMinute, timeFilter),
    (v) => v.length,
    (d) => d.start_station_id
  );
  
  const arrivals = d3.rollup(
    filterByMinute(arrivalsByMinute, timeFilter),
    (v) => v.length,
    (d) => d.end_station_id
  );
  
  return stations.map((station) => {
    let id = station.short_name;
    station.arrivals = arrivals.get(id) ?? 0;
    station.departures = departures.get(id) ?? 0;
    station.totalTraffic = station.arrivals + station.departures;
    return station;
  });
}

// --- Everything else inside one async load handler ---
map.on('load', async () => {
  console.log('Map ready ✅');

  // =========================
  // STEP 2: Bike-lane layers
  // =========================
  const BOSTON_LANES_URL =
    'https://bostonopendata-boston.opendata.arcgis.com/datasets/boston::existing-bike-network-2022.geojson';
  const CAMBRIDGE_LANES_URL =
    'https://raw.githubusercontent.com/cambridgegis/cambridgegis_data/main/Recreation/Bike_Facilities/RECREATION_BikeFacilities.geojson';

  map.addSource('boston-lanes', { type: 'geojson', data: BOSTON_LANES_URL });
  map.addLayer({
    id: 'boston-lanes', type: 'line', source: 'boston-lanes',
    paint: { 'line-color': '#23b55e', 'line-width': 2.5, 'line-opacity': 0.6 }
  });

  map.addSource('cambridge-lanes', { type: 'geojson', data: CAMBRIDGE_LANES_URL });
  map.addLayer({
    id: 'cambridge-lanes', type: 'line', source: 'cambridge-lanes',
    paint: { 'line-color': '#1a73e8', 'line-width': 2.5, 'line-opacity': 0.6 }
  });

  // Fit bounds to both cities
  const [bos, cam] = await Promise.all([
    fetch(BOSTON_LANES_URL).then(r => r.json()),
    fetch(CAMBRIDGE_LANES_URL).then(r => r.json())
  ]);
  const fc = { type: 'FeatureCollection', features: [...bos.features, ...cam.features] };
  const bbox = turf.bbox(fc);
  map.fitBounds(bbox, { padding: 50, duration: 0 });

  // =====================================
  // STEP 3: Adding bike stations via SVG
  // =====================================
  const STATIONS_URL = 'https://gbfs.bluebikes.com/gbfs/en/station_information.json';
  const jsonData = await fetch(STATIONS_URL).then(r => r.json());
  let stations = jsonData.data.stations;

  const svg = d3.select('#map').select('svg');

  const circles = svg
    .selectAll('circle')
    .data(stations, (d) => d.short_name)
    .enter()
    .append('circle')
    .attr('r', 5)
    .attr('fill', 'steelblue')
    .attr('stroke', 'white')
    .attr('stroke-width', 1)
    .attr('opacity', 0.8);

  // Function to update circle positions
  function updatePositions() {
    circles
      .attr('cx', (d) => getCoords(d).cx)
      .attr('cy', (d) => getCoords(d).cy);
  }

  updatePositions();
  map.on('move', updatePositions);
  map.on('zoom', updatePositions);
  map.on('resize', updatePositions);
  map.on('moveend', updatePositions);

  // =========================================
  // STEP 4: Loading and parsing traffic data
  // =========================================
  const TRIPS_URL = 'https://dsc106.com/labs/lab07/data/bluebikes-traffic-2024-03.csv';

  let trips = await d3.csv(TRIPS_URL, (trip) => {
    trip.started_at = new Date(trip.started_at);
    trip.ended_at = new Date(trip.ended_at);
    
    // Add to time buckets
    let startedMinutes = minutesSinceMidnight(trip.started_at);
    let endedMinutes = minutesSinceMidnight(trip.ended_at);
    departuresByMinute[startedMinutes].push(trip);
    arrivalsByMinute[endedMinutes].push(trip);
    
    return trip;
  });

  console.log('Trips loaded:', trips.length);

  // Compute initial station traffic (all time)
  stations = computeStationTraffic(stations);

  // Create radius scale
  const radiusScale = d3
    .scaleSqrt()
    .domain([0, d3.max(stations, (d) => d.totalTraffic)])
    .range([3, 18]);

  // Create traffic flow color scale
  let stationFlow = d3.scaleQuantize().domain([0, 1]).range([0, 0.5, 1]);

  // Update circles with traffic data
  circles
    .attr('r', (d) => radiusScale(d.totalTraffic))
    .style('--departure-ratio', (d) => stationFlow(d.departures / d.totalTraffic))
    .each(function (d) {
      d3.select(this)
        .append('title')
        .text(
          `${d.name}\n${d.totalTraffic} trips (${d.departures} departures, ${d.arrivals} arrivals)`
        );
    });

  // =========================================
  // STEP 5: Interactive time filtering
  // =========================================
  const timeSlider = document.getElementById('time-slider');
  const selectedTime = document.getElementById('selected-time');
  const anyTimeLabel = document.getElementById('any-time');

  function updateScatterPlot(timeFilter) {
    const filteredStations = computeStationTraffic(stations, timeFilter);
    
    // Adjust radius scale range based on filter
    timeFilter === -1 ? radiusScale.range([3, 18]) : radiusScale.range([3, 30]);
    
    circles
      .data(filteredStations, (d) => d.short_name)
      .join('circle')
      .attr('r', (d) => radiusScale(d.totalTraffic))
      .style('--departure-ratio', (d) => 
        d.totalTraffic > 0 ? stationFlow(d.departures / d.totalTraffic) : 0.5
      );
  }

  function updateTimeDisplay() {
    let timeFilter = Number(timeSlider.value);
    
    if (timeFilter === -1) {
      selectedTime.textContent = '';
      anyTimeLabel.style.display = 'block';
    } else {
      selectedTime.textContent = formatTime(timeFilter);
      anyTimeLabel.style.display = 'none';
    }
    
    updateScatterPlot(timeFilter);
  }

  timeSlider.addEventListener('input', updateTimeDisplay);
  updateTimeDisplay(); // Initialize
});