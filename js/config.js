// Wandelvrij – instellingen. Pas dit aan voor je eigen kopie van het project.
window.WANDELVRIJ_CONFIG = {
  // GitHub-repository waar gemeenschapsroutes worden verzameld ("gebruiker/repo").
  githubRepo: "tijsz0nderh/dwaalspoor",
  feedbackmail: "dwaalspoor.hike@gmail.com",
  githubBranch: "main",

  // Startpositie van de kaart als GPS (nog) niet beschikbaar is: Vlaanderen.
  startView: { lat: 51.0, lon: 4.4, zoom: 9 },

  // Wandelsnelheid voor tijdsinschatting (km/u) + extra minuten per 100 hoogtemeter.
  speedKmh: 4.5,
  minutesPer100mUp: 10,

  // Afwijking van de route waarna je een waarschuwing krijgt (meter).
  offRouteMeters: 45,

  // Externe gratis diensten (allemaal zonder account of sleutel).
  overpass: [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ],
  brouter: "https://brouter.de/brouter",
  waymarked: "https://hiking.waymarkedtrails.org/api/v1",
  brouterProfile: "hiking-mountain",
  elevation: "https://api.open-meteo.com/v1/elevation",
  geocoder: "https://nominatim.openstreetmap.org/search",

  baseLayers: [
    {
      id: "osm", name: "OpenStreetMap",
      url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bijdragers'
    },
    {
      id: "topo", name: "Topografisch (hoogtelijnen)",
      url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", maxZoom: 17, subdomains: "abc",
      attribution: 'Kaart: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA), data &copy; OpenStreetMap-bijdragers'
    },
    {
      id: "sat", name: "Luchtfoto",
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", maxZoom: 19,
      attribution: "Beelden &copy; Esri en partners"
    }
  ],
  trailsOverlay: {
    url: "https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png", maxZoom: 18, opacity: 0.75,
    attribution: 'Routes: <a href="https://hiking.waymarkedtrails.org">Waymarked Trails</a>'
  }
};
