import { DAILY_FORTUNE, FORECAST_CITIES, WEATHER_FORECAST, type IAgentTool } from './agent-run.js';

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

export const forecastTool: IAgentTool = {
  name: WEATHER_FORECAST,
  description:
    'Get a real forecast for today or tomorrow in a supported Korean city, in local time. Prefer this over search for weather. Ask which city if unknown. Use only a listed city, never a street address. Credit the source and distinguish forecast from observation.',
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
    "Give today's playful daily fortune, for entertainment only. Call with {} for a general reading. Only include a zodiac animal the user named. Never ask for personal or birth details. No network is used.",
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: { animal: { type: 'string', enum: ANIMALS } },
    required: [],
  },
};
