export interface HeightSource {
  heightAt(x: number, z: number): number;
}
