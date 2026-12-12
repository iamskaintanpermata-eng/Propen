CREATE TABLE "LOKASI_PEMBUANGAN" (
    "id_lokasi" TEXT NOT NULL,
    "nama_lokasi" TEXT NOT NULL,
    "alamat" TEXT,
    "koordinat_lat" DOUBLE PRECISION NOT NULL,
    "koordinat_long" DOUBLE PRECISION NOT NULL,
    "radius_geofence" INTEGER NOT NULL DEFAULT 100,
    "aktif" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "LOKASI_PEMBUANGAN_pkey" PRIMARY KEY ("id_lokasi")
);

ALTER TABLE "PENUGASAN_PENGANGKUTAN"
ADD COLUMN "koordinat_lat_tpa_target" DOUBLE PRECISION,
ADD COLUMN "koordinat_long_tpa_target" DOUBLE PRECISION;
