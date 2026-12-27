import { describe, expect, it } from 'vitest';
import { loadSync, type ServiceDefinition } from '@grpc/proto-loader';
import { GRPC_LOADER_OPTIONS, PROTO_PATHS } from '@wolfari/contracts/grpc';
import { forecastHours } from './travel-proxy';

describe('forecastHours', () => {
  it('keeps the hours Travel sent, zeros included, after a trip over gRPC', () => {
    const { GetWeather } = loadSync(PROTO_PATHS.travel, GRPC_LOADER_OPTIONS)[
      'wolfari.travel.v1.TravelService'
    ] as ServiceDefinition;
    const sent = {
      data: {
        temperature_c: 28,
        hours: [
          { hour: 0, temperature_c: 21.5, rain_probability: 0, weather_code: 0, is_day: false },
          { hour: 15, temperature_c: 28, rain_probability: 0.75, weather_code: 63, is_day: true },
        ],
      },
    };
    const received = GetWeather!.responseDeserialize(GetWeather!.responseSerialize(sent)) as {
      data: { hours: unknown };
    };
    expect(forecastHours(received.data.hours)).toEqual(sent.data.hours);
  });
  it('answers an empty list for a day without hours, and null for what an hour lacks', () => {
    expect(forecastHours(undefined)).toEqual([]);
    expect(forecastHours([{ hour: 9, temperature_c: 24, rain_probability: 0.1 }])).toEqual([
      { hour: 9, temperature_c: 24, rain_probability: 0.1, weather_code: null, is_day: null },
    ]);
  });
});
