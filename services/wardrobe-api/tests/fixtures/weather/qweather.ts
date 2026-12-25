export const SHANGHAI_LOCATION = {
  locationId: "101020100",
  displayName: "上海",
  timezone: "Asia/Shanghai",
  centroidLatitude: 31.23037,
  centroidLongitude: 121.4737,
};

export const GEO_SUCCESS = {
  code: "200",
  location: [{
    name: "上海",
    id: "101020100",
    lat: "31.23037",
    lon: "121.47370",
    adm2: "上海",
    adm1: "上海市",
    country: "中国",
    tz: "Asia/Shanghai",
    utcOffset: "+08:00",
    isDst: "0",
    type: "city",
    rank: "11",
    fxLink: "https://www.qweather.com/weather/shanghai-101020100.html",
  }],
  refer: { sources: ["QWeather"], license: ["QWeather Developers License"] },
};

export const CURRENT_V1_SUCCESS = {
  metadata: {
    tag: "fixture-current-v1",
    attributions: ["https://developer.qweather.com/attribution.html"],
  },
  validTime: "2026-07-14T11:54Z",
  condition: { text: "多云", code: "101" },
  temperature: { value: 31.2, unit: "°C" },
  feelsLike: { value: 34.8, unit: "°C" },
  humidity: 0.68,
  wind: {
    direction: { degree: 135, compass: "se" },
    speed: { value: 2.5, unit: "m/s" },
    scale: 2,
  },
  windGust: { value: 5, unit: "m/s" },
  precipitation: { amount: { value: 0, unit: "mm" }, intensity: { value: 0, unit: "mm/h" }, type: "none" },
  pressure: { value: 1004.5, unit: "hPa" },
  visibility: { value: 29020, unit: "m" },
  cloudCover: 0.74,
  uvIndex: 3,
};

export const HOURLY_V1_SUCCESS = {
  metadata: {
    tag: "fixture-hourly-v1",
    attributions: ["https://developer.qweather.com/attribution.html"],
  },
  hours: [
    {
      forecastTime: "2026-12-25T01:00Z",
      condition: { text: "晴", code: "100" },
      temperature: { value: 8.4, unit: "°C" },
      feelsLike: { value: 2.9, unit: "°C" },
      humidity: 0.42,
      wind: { direction: { degree: 123, compass: "se" }, speed: { value: 4, unit: "m/s" }, scale: 3 },
      windGust: { value: 8, unit: "m/s" },
      precipitation: { amount: { value: 0.12, unit: "mm" }, probability: 0.31 },
      cloudCover: 0.15,
      uvIndex: 2,
    },
    {
      forecastTime: "2026-12-25T02:00Z",
      condition: { text: "多云", code: "101" },
      temperature: { value: 0, unit: "°C" },
      feelsLike: { value: -2.5, unit: "°C" },
      humidity: 0,
      wind: { direction: { degree: 0, compass: "n" }, speed: { value: 0, unit: "m/s" }, scale: 0 },
      precipitation: { amount: { value: 0, unit: "mm" }, probability: 0 },
      cloudCover: 0,
      uvIndex: 0,
    },
  ],
};

export const DAILY_V1_SUCCESS = {
  metadata: {
    tag: "fixture-daily-v1",
    attributions: ["https://developer.qweather.com/attribution.html"],
  },
  days: [
    {
      forecastStartTime: "2026-07-13T16:00Z",
      forecastEndTime: "2026-07-14T16:00Z",
      temperatureMax: { value: 34, unit: "°C" },
      temperatureMin: { value: 27, unit: "°C" },
      uvIndexMax: 8,
      humidity: 0.72,
      cloudCover: 0.6,
      precipitation: { amount: { value: 1.2, unit: "mm" } },
      daytime: {
        condition: { code: "101", text: "多云" },
        precipitation: { amount: { value: 1.2, unit: "mm" } },
      },
      nighttime: {
        condition: { code: "305", text: "小雨" },
        precipitation: { amount: { value: 9.9, unit: "mm" } },
      },
      astro: {
        sunrise: "2026-07-13T21:00Z",
        sunset: "2026-07-14T10:59Z",
      },
    },
    {
      forecastStartTime: "2026-07-14T16:00Z",
      forecastEndTime: "2026-07-15T16:00Z",
      temperatureMax: { value: 33, unit: "°C" },
      temperatureMin: { value: 26, unit: "°C" },
      uvIndexMax: 9,
      // No top-level calendar-day precip/humidity/cloudCover: must stay omitted, never summed from daytime+nighttime.
      daytime: {
        condition: { code: "100", text: "晴" },
        precipitation: { amount: { value: 2, unit: "mm" } },
      },
      nighttime: {
        condition: { code: "150", text: "晴" },
        precipitation: { amount: { value: 3, unit: "mm" } },
      },
      astro: {
        sunrise: null,
        sunset: null,
      },
    },
  ],
};

export const WEATHER_CACHE_KEY = {
  provider: "qweather" as const,
  locationId: "101020100",
  endpoint: "now" as const,
  lang: "zh" as const,
  unit: "m" as const,
};
