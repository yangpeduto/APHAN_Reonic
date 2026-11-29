import type { ExamplePhotoKey } from './detailManualAndExampleLogic';
import roofOverviewPhotoUrl from '../../../data/test-cases/TC-01-happy-path/photos/02_roof_south_frankfurt_pan.jpg';
import roofTilePhotoUrl from '../../../data/test-cases/TC-01-happy-path/photos/03_roof_tile_closeup_frankfurt_pan.jpg';
import meterCabinetPhotoUrl from '../../../data/test-cases/TC-01-happy-path/photos/04_meter_cabinet_modern_hager.jpg';
import hakPhotoUrl from '../../../data/test-cases/TC-01-happy-path/photos/05_service_connection_box_hak_63a.jpg';
import heatingSystemPhotoUrl from '../../../data/test-cases/TC-01-happy-path/photos/06_gas_boiler_with_storage_tank.jpg';
import outdoorLocationPhotoUrl from '../../../data/test-cases/TC-01-happy-path/photos/07_heat_pump_outdoor_location_garden.jpg';
import nameplatePhotoUrl from '../../../data/test-cases/TC-04-hot-water-conflict/photos/05_boiler_nameplate_closeup.jpg';

/** Real example photo per photo point ("so fotografieren"). Never counts as evidence. */
export const EXAMPLE_PHOTO_URL_BY_KEY: Record<ExamplePhotoKey, string> = {
  hak: hakPhotoUrl,
  meter_cabinet: meterCabinetPhotoUrl,
  outdoor_location: outdoorLocationPhotoUrl,
  roof_overview: roofOverviewPhotoUrl,
  roof_tile: roofTilePhotoUrl,
  heating_system: heatingSystemPhotoUrl,
  nameplate: nameplatePhotoUrl,
};
