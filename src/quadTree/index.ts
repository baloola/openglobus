import { CubeQuadTreeStrategy, EquiangularCubeQuadTreeStrategy } from "./cube/CubeQuadTreeStrategy";
import { EarthQuadTreeStrategy } from "./earth/EarthQuadTreeStrategy";
import { EarthPolarQuadTreeStrategy } from "./polar/EarthPolarQuadTreeStrategy";
import { EquiQuadTreeStrategy } from "./equi/EquiQuadTreeStrategy";
import { EPSG4326QuadTreeStrategy } from "./EPSG4326/EPSG4326QuadTreeStrategy";
import { QuadTreeStrategy } from "./QuadTreeStrategy";
import { Wgs84QuadTreeStrategy } from "./wgs84/Wgs84QuadTreeStrategy";

const quadTreeStrategyType = {
    cube: CubeQuadTreeStrategy,
    cubeEquiangular: EquiangularCubeQuadTreeStrategy,
    epsg4326: EPSG4326QuadTreeStrategy,
    earth: EarthQuadTreeStrategy,
    earthPolar: EarthPolarQuadTreeStrategy,
    equi: EquiQuadTreeStrategy,
    wgs84: Wgs84QuadTreeStrategy
};

export {
    quadTreeStrategyType,
    QuadTreeStrategy,
    Wgs84QuadTreeStrategy,
    EquiQuadTreeStrategy,
    EarthQuadTreeStrategy,
    EarthPolarQuadTreeStrategy,
    CubeQuadTreeStrategy,
    EquiangularCubeQuadTreeStrategy
};
