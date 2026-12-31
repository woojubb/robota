import {
  DAILY_FORTUNE,
  FORECAST_CITIES,
  WEATHER_FORECAST,
  WEATHER_OBSERVATION,
  type IAgentTool,
} from './agent-run.js';

export const ANIMALS = [
  'rat',
  'ox',
  'tiger',
  'rabbit',
  'dragon',
  'snake',
  'horse',
  'goat',
  'monkey',
  'rooster',
  'dog',
  'pig',
];

export const observationTool: IAgentTool = {
  name: WEATHER_OBSERVATION,
  description:
    'Get current measured weather in a supported Korean city. Use for conditions now, including the current temperature or rain. Ask for a city if unclear. Give the observation time and source. On failure report that observations are unavailable. Never substitute a forecast, search, or guess.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: { city: { type: 'string', enum: [...FORECAST_CITIES] } },
    required: ['city'],
  },
};

export const forecastTool: IAgentTool = {
  name: WEATHER_FORECAST,
  description:
    'Get predicted weather for today or tomorrow in a supported Korean city, in local time. Use for forecasts only. Never use a prediction to answer a request for measured conditions. Ask which city if unknown. Use only a listed city, never a street address. Credit the source.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      city: { type: 'string', enum: [...FORECAST_CITIES] },
      day: { type: 'string', enum: ['today', 'tomorrow'] },
    },
    required: ['city'],
  },
};

export const fortuneTool: IAgentTool = {
  name: DAILY_FORTUNE,
  description:
    "Generate today's local fortune for entertainment, including a love reading. Use {} or a zodiac animal the user named. Never ask for personal or birth details. This uses no network. Never substitute it for a reading from a requested site.",
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: { animal: { type: 'string', enum: ANIMALS } },
    required: [],
  },
};
