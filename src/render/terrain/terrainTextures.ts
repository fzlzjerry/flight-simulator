/**
 * CC0 aerial texture set used as near-range terrain detail (fetched by tools/fetch-textures.ts into
 * public/textures/, recorded in ASSETS.md). `tile_m` is the real-world size of one texture tile.
 */
export interface TerrainTexture {
  id: string;
  file: string;
  tile_m: number;
  url: string;
  sha256: string;
  author: string;
}

export const TERRAIN_TEXTURES: TerrainTexture[] = [
  {
    id: 'grass',
    file: 'textures/aerial_grass_rock.jpg',
    tile_m: 15,
    url: 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/aerial_grass_rock/aerial_grass_rock_diff_1k.jpg',
    sha256: '57b8041bfe0d0f01430e4dbaad45e7ddddf0a9fc97317f90dbc51f7b0d9e1b5d',
    author: 'Rob Tuytel (Poly Haven, CC0)',
  },
  {
    id: 'rock',
    file: 'textures/rocky_terrain_02.jpg',
    tile_m: 90,
    url: 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rocky_terrain_02/rocky_terrain_02_diff_1k.jpg',
    sha256: 'd570c10b1d5302f4fde9e0e94f4cbab0d5e112fc3fe2b3b91c38a98bd3ddaf4b',
    author: 'Amal Kumar (Poly Haven, CC0)',
  },
  {
    id: 'sand',
    file: 'textures/aerial_sand.jpg',
    tile_m: 15,
    url: 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/aerial_sand/aerial_sand_diff_1k.jpg',
    sha256: 'd5195c44aec087d2a30d3ca3a3fa3458a1898986e0572e9a8043f8245598557a',
    author: 'Rob Tuytel (Poly Haven, CC0)',
  },
  {
    id: 'snow',
    file: 'textures/snow_field_aerial.jpg',
    tile_m: 80,
    url: 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/snow_field_aerial/snow_field_aerial_col_1k.jpg',
    sha256: '902e1fef8f1bcc2f158fbb118239e29159978fd7b8e241d2d0f404b8dbecf718',
    author: 'Rob Tuytel (Poly Haven, CC0)',
  },
];
