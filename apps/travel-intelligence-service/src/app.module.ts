import { DssController } from './dss/dss.grpc';
import { TravelAdminController, TravelAdminService } from './admin.controller';
import { DssService } from './dss/dss.service';
import { Module } from '@nestjs/common';
import { DresscodeRankingService } from './dresscode/dresscode-ranking.service';
import { DresscodeRankingController } from './dresscode.grpc';
import { InfrastructureModule } from '@wolfari/common';
import { DatabaseModule } from '@wolfari/database';
import { PlacesService } from './places.service';
import { PlacesController } from './places.grpc';
import { RouteService } from './route.service';
import { RouteController } from './route.grpc';
import { TransferDurationsController } from './transfer-durations.grpc';
import { WeatherService } from './weather.service';
import { WeatherController } from './weather.grpc';
import { RecommendationService } from './recommendation.service';
import { RecommendationController } from './recommendation.grpc';
import { PoiImageController } from './poi-image.grpc';
import { ClothingNoticesController } from './clothing-notices/clothing-notices.grpc';
import { ClothingNoticesService } from './clothing-notices/clothing-notices.service';
import { ClothingNoticesWeatherAdapter } from './clothing-notices/weather.adapter';

@Module({
  imports: [
    InfrastructureModule.forApp('travel-intelligence-service'),
    DatabaseModule.forService('travel'),
  ],
  controllers: [
    ClothingNoticesController,
    DresscodeRankingController,
    PlacesController,
    RouteController,
    TransferDurationsController,
    WeatherController,
    RecommendationController,
    DssController,
    PoiImageController,
    TravelAdminController,
  ],
  providers: [
    TravelAdminService,
    PlacesService,
    RouteService,
    WeatherService,
    RecommendationService,
    DssService,
    DresscodeRankingService,
    ClothingNoticesService,
    ClothingNoticesWeatherAdapter,
  ],
})
export class AppModule {}
