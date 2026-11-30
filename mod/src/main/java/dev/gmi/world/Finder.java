package dev.gmi.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import net.minecraft.core.SectionPos;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;
import java.util.Set;

/**
 * The nearest blocks of some kinds, from every chunk the server has: loaded chunks are read on the
 * server thread in short slices between ticks (palette checks skip sections without the kind);
 * chunks that are only saved are read from the region files through the server's own async IO and
 * decoded off the server thread. Rings of chunks outward from the centre; it stops once the
 * nearest `max` are certain. Chunks never generated are unknown.
 */
final class Finder {
	record Hit(int x, int y, int z, String block, boolean exposed, boolean loaded, double d) {}

	/** server-thread time per slice; the rest of the ring waits for the next slice */
	private static final long SLICE_NANOS = 4_000_000L;

	private final ServerLevel level;
	private final Set<Block> want;
	private final double cx, cy, cz;
	private final int radius, max, ymin, ymax;
	private final boolean exposedOnly, loadedOnly;
	private final PriorityQueue<Hit> heap = new PriorityQueue<>(Comparator.comparingDouble(Hit::d).reversed());
	private int loaded, saved, unknown, slices;

	Finder(ServerLevel level, Set<Block> want, double cx, double cy, double cz, int radius, int max, boolean exposedOnly, boolean loadedOnly, int ymin, int ymax) {
		this.level = level; this.want = want; this.cx = cx; this.cy = cy; this.cz = cz;
		this.radius = radius; this.max = max; this.exposedOnly = exposedOnly; this.loadedOnly = loadedOnly;
		this.ymin = Math.max(ymin, level.getMinY()); this.ymax = Math.min(ymax, level.getMaxY());
	}

	JsonObject run() throws Exception {
		long t0 = System.nanoTime();
		int ccx = (int) Math.floor(cx) >> 4, ccz = (int) Math.floor(cz) >> 4;
		int rings = (radius + 15) >> 4;
		int reached = 0;
		for (int k = 0; k <= rings; k++) {
			List<ChunkPos> ring = new ArrayList<>();
			for (int dx = -k; dx <= k; dx++) for (int dz = -k; dz <= k; dz++) {
				if (Math.max(Math.abs(dx), Math.abs(dz)) != k) continue;
				ChunkPos cp = new ChunkPos(ccx + dx, ccz + dz);
				if (horizontalMin(cp) <= radius) ring.add(cp);
			}
			List<ChunkPos> notLoaded = new ArrayList<>();
			List<ChunkPos> pending = ring;
			while (!pending.isEmpty()) {
				final List<ChunkPos> todo = pending;
				final double cut = cutoff();
				Slice s = GmiWorld.onServer(() -> scanLoaded(todo, cut), 10_000);
				slices++;
				s.hits.forEach(this::offer);
				notLoaded.addAll(s.notLoaded);
				pending = s.rest;
			}
			if (!loadedOnly) readSaved(notLoaded);
			else unknown += notLoaded.size();
			reached = k;
			// every chunk of the next ring is at least k*16 blocks away horizontally
			if (heap.size() >= max && heap.peek().d <= k * 16) break;
		}
		List<Hit> hits = new ArrayList<>(heap);
		hits.sort(Comparator.comparingDouble(Hit::d));
		JsonArray found = new JsonArray();
		for (Hit h : hits) {
			JsonObject o = new JsonObject();
			o.addProperty("block", h.block);
			JsonArray p = new JsonArray(); p.add(h.x); p.add(h.y); p.add(h.z);
			o.add("pos", p);
			o.addProperty("dist", Json.r(h.d));
			o.addProperty("exposed", h.exposed);
			o.addProperty("loaded", h.loaded);
			found.add(o);
		}
		JsonObject r = new JsonObject();
		r.add("found", found);
		JsonObject chunks = new JsonObject();
		chunks.addProperty("loaded", loaded); chunks.addProperty("saved", saved); chunks.addProperty("unknown", unknown);
		r.add("chunks", chunks);
		r.addProperty("searched", Math.min(radius, (reached + 1) * 16));
		r.addProperty("slices", slices);
		r.addProperty("ms", (System.nanoTime() - t0) / 1_000_000);
		return r;
	}

	private double horizontalMin(ChunkPos cp) {
		double dx = Math.max(0, Math.max(cp.getMinBlockX() - cx, cx - (cp.getMaxBlockX() + 1)));
		double dz = Math.max(0, Math.max(cp.getMinBlockZ() - cz, cz - (cp.getMaxBlockZ() + 1)));
		return Math.hypot(dx, dz);
	}

	private double cutoff() { return heap.size() >= max ? heap.peek().d : Double.MAX_VALUE; }

	private void offer(Hit h) {
		if (heap.size() < max) heap.add(h);
		else if (h.d < heap.peek().d) { heap.poll(); heap.add(h); }
	}

	private double dist(int x, int y, int z) { return Math.sqrt(sq(x + 0.5 - cx) + sq(y + 0.5 - cy) + sq(z + 0.5 - cz)); }
	private static double sq(double v) { return v * v; }

	record Slice(List<Hit> hits, List<ChunkPos> notLoaded, List<ChunkPos> rest) {}

	/** on the server thread: scan loaded chunks until the slice's time is up */
	private Slice scanLoaded(List<ChunkPos> todo, double cut) {
		long start = System.nanoTime();
		List<Hit> hits = new ArrayList<>();
		List<ChunkPos> notLoaded = new ArrayList<>();
		PriorityQueue<Hit> local = new PriorityQueue<>(Comparator.comparingDouble(Hit::d).reversed());
		int i = 0;
		for (; i < todo.size(); i++) {
			if (i > 0 && System.nanoTime() - start > SLICE_NANOS) break;
			ChunkPos cp = todo.get(i);
			LevelChunk chunk = level.getChunkSource().getChunkNow(cp.x, cp.z);
			if (chunk == null) { notLoaded.add(cp); continue; }
			loaded++;
			LevelChunkSection[] sections = chunk.getSections();
			for (int si = 0; si < sections.length; si++) {
				LevelChunkSection sec = sections[si];
				if (sec == null || sec.hasOnlyAir() || !sec.maybeHas(st -> want.contains(st.getBlock()))) continue;
				int by = SectionPos.sectionToBlockCoord(chunk.getSectionYFromSectionIndex(si));
				if (by + 15 < ymin || by > ymax) continue;
				for (int y = 0; y < 16; y++) {
					int wy = by + y;
					if (wy < ymin || wy > ymax) continue;
					for (int z = 0; z < 16; z++) for (int x = 0; x < 16; x++) {
						BlockState st = sec.getBlockState(x, y, z);
						if (!want.contains(st.getBlock())) continue;
						int wx = cp.getMinBlockX() + x, wz = cp.getMinBlockZ() + z;
						double d = dist(wx, wy, wz);
						if (d > radius || d >= cut) continue;
						double localCut = local.size() >= max ? local.peek().d : Double.MAX_VALUE;
						if (d >= localCut) continue;
						boolean open = exposedLoaded(wx, wy, wz);
						if (exposedOnly && !open) continue;
						local.add(new Hit(wx, wy, wz, Json.blockName(st), open, true, d));
						if (local.size() > max) local.poll();
					}
				}
			}
		}
		hits.addAll(local);
		return new Slice(hits, notLoaded, new ArrayList<>(todo.subList(i, todo.size())));
	}

	private boolean exposedLoaded(int x, int y, int z) {
		int[][] faces = {{1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}, {0, 0, -1}};
		for (int[] f : faces) {
			int nx = x + f[0], ny = y + f[1], nz = z + f[2];
			if (ny < level.getMinY() || ny > level.getMaxY()) return true;
			LevelChunk c = level.getChunkSource().getChunkNow(nx >> 4, nz >> 4);
			if (c == null) continue;
			if (open(c.getBlockState(new BlockPos(nx, ny, nz)))) return true;
		}
		return false;
	}

	/** a face a player can stand at: air or a non-occluding block, never water or lava (an underwater
	 *  ore is no walk away: god:chat 2026-11-30 sent the agent to coal beside an underground pocket of water) */
	static boolean open(BlockState s) { return s.getFluidState().isEmpty() && (s.isAir() || !s.canOcclude()); }

	// ---- saved chunks: the region files, through the server's async IO ----------------------------

	private void readSaved(List<ChunkPos> chunks) throws Exception {
		if (chunks.isEmpty()) return;
		for (ChunkPos cp : chunks) {
			CompoundTag tag = Saved.read(level, cp);
			if (tag == null) { unknown++; continue; }
			saved++;
			scanSaved(cp, tag);
		}
	}

	private void scanSaved(ChunkPos cp, CompoundTag tag) {
		Map<Integer, CompoundTag> byY = Saved.sections(tag);
		Map<Integer, Saved.Decoded> decoded = new HashMap<>();
		for (Map.Entry<Integer, CompoundTag> e : byY.entrySet()) {
			int sy = e.getKey();
			int by = sy << 4;
			if (by + 15 < ymin || by > ymax) continue;
			Saved.Decoded d = decoded.computeIfAbsent(sy, k -> Saved.decode(byY.get(k)));
			if (d == null) continue;
			boolean any = false;
			for (BlockState s : d.palette()) if (want.contains(s.getBlock())) { any = true; break; }
			if (!any) continue;
			for (int y = 0; y < 16; y++) {
				int wy = by + y;
				if (wy < ymin || wy > ymax) continue;
				for (int z = 0; z < 16; z++) for (int x = 0; x < 16; x++) {
					BlockState st = d.at(x, y, z);
					if (!want.contains(st.getBlock())) continue;
					int wx = cp.getMinBlockX() + x, wz = cp.getMinBlockZ() + z;
					double dd = dist(wx, wy, wz);
					if (dd > radius || dd >= cutoff()) continue;
					boolean open = exposedSaved(byY, decoded, x, wy, z);
					if (exposedOnly && !open) continue;
					offer(new Hit(wx, wy, wz, Json.blockName(st), open, false, dd));
				}
			}
		}
	}

	/** a neighbour inside this chunk is open (across the chunk's edge counts as unknown, so closed) */
	private boolean exposedSaved(Map<Integer, CompoundTag> byY, Map<Integer, Saved.Decoded> decoded, int x, int wy, int z) {
		int[][] faces = {{1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}, {0, 0, -1}};
		for (int[] f : faces) {
			int nx = x + f[0], ny = wy + f[1], nz = z + f[2];
			if (nx < 0 || nx > 15 || nz < 0 || nz > 15) continue;
			if (ny < level.getMinY() || ny > level.getMaxY()) return true;
			int sy = ny >> 4;
			if (!byY.containsKey(sy)) return true;
			Saved.Decoded d = decoded.computeIfAbsent(sy, k -> Saved.decode(byY.get(k)));
			if (d == null || open(d.at(nx, ny & 15, nz))) return true;
		}
		return false;
	}
}
