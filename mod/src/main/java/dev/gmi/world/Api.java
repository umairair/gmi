package dev.gmi.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.datafixers.util.Pair;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Holder;
import net.minecraft.core.HolderSet;
import net.minecraft.core.Registry;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.TagKey;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.biome.Biome;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.levelgen.structure.Structure;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The loopback HTTP API (GET, JSON, `Authorization: Bearer <token>`). Endpoints, all under /v1:
 * info, find, players, entities, events, block, volume, locate. Coordinates are block coordinates;
 * `dim` is overworld (default), the_nether or the_end. Errors are {"error": "..."} with 4xx/5xx.
 */
final class Api {
	private final int port;
	private final byte[] token;
	private HttpServer http;
	private ExecutorService pool;

	Api(int port, String token) { this.port = port; this.token = token.getBytes(StandardCharsets.UTF_8); }

	void start() throws IOException {
		http = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 16);
		pool = Executors.newFixedThreadPool(4, r -> { Thread t = new Thread(r, "gmi-world-api"); t.setDaemon(true); return t; });
		http.setExecutor(pool);
		route("info", q -> GmiWorld.onServer(this::info, 5000));
		route("find", this::find);
		route("players", q -> GmiWorld.onServer(this::players, 5000));
		route("entities", q -> GmiWorld.onServer(() -> entities(q), 5000));
		route("events", q -> Events.since(lng(q, "since", 0), (int) Math.min(lng(q, "max", 500), 4096)));
		route("block", this::block);
		route("volume", this::volume);
		route("locate", q -> GmiWorld.onServer(() -> locate(q), 60_000));
		http.start();
	}

	void stop() { if (http != null) http.stop(0); if (pool != null) pool.shutdownNow(); }

	interface Handler { JsonElement handle(Map<String, String> q) throws Exception; }

	static final class BadRequest extends RuntimeException { BadRequest(String m) { super(m); } }

	private void route(String name, Handler h) {
		http.createContext("/v1/" + name, ex -> {
			int code = 200;
			JsonElement body;
			try {
				String auth = ex.getRequestHeaders().getFirst("Authorization");
				byte[] got = auth != null && auth.startsWith("Bearer ") ? auth.substring(7).getBytes(StandardCharsets.UTF_8) : new byte[0];
				if (!MessageDigest.isEqual(got, token)) { code = 401; body = err("bad or missing token"); }
				else if (!"GET".equals(ex.getRequestMethod())) { code = 405; body = err("GET only"); }
				else body = h.handle(query(ex));
			} catch (BadRequest e) {
				code = 400; body = err(e.getMessage());
			} catch (Exception e) {
				Throwable c = e.getCause() instanceof BadRequest b ? b : e;
				code = c instanceof BadRequest ? 400 : 500;
				body = err(c.getMessage() == null ? c.toString() : c.getMessage());
				if (code == 500) GmiWorld.LOG.warn("GMI world API {} failed", name, e);
			}
			send(ex, code, body);
		});
	}

	private static JsonObject err(String m) { JsonObject o = new JsonObject(); o.addProperty("error", m); return o; }

	private static void send(HttpExchange ex, int code, JsonElement body) throws IOException {
		byte[] b = GmiWorld.GSON.toJson(body).getBytes(StandardCharsets.UTF_8);
		ex.getResponseHeaders().set("Content-Type", "application/json");
		ex.sendResponseHeaders(code, b.length);
		try (OutputStream o = ex.getResponseBody()) { o.write(b); }
	}

	private static Map<String, String> query(HttpExchange ex) {
		Map<String, String> q = new HashMap<>();
		String raw = ex.getRequestURI().getRawQuery();
		if (raw == null) return q;
		for (String kv : raw.split("&")) {
			int i = kv.indexOf('=');
			String k = URLDecoder.decode(i < 0 ? kv : kv.substring(0, i), StandardCharsets.UTF_8);
			q.put(k, i < 0 ? "" : URLDecoder.decode(kv.substring(i + 1), StandardCharsets.UTF_8));
		}
		return q;
	}

	private static long lng(Map<String, String> q, String k, long def) {
		String v = q.get(k);
		if (v == null || v.isEmpty()) return def;
		try { return Long.parseLong(v); } catch (NumberFormatException e) { throw new BadRequest(k + " must be an integer"); }
	}

	private static double dbl(Map<String, String> q, String k) {
		String v = q.get(k);
		if (v == null) throw new BadRequest("missing " + k);
		try { return Double.parseDouble(v); } catch (NumberFormatException e) { throw new BadRequest(k + " must be a number"); }
	}

	private static Identifier ident(String s) {
		Identifier id = Identifier.tryParse(s.contains(":") ? s : "minecraft:" + s);
		if (id == null) throw new BadRequest("bad name " + s);
		return id;
	}

	private static MinecraftServer server() {
		MinecraftServer s = GmiWorld.server;
		if (s == null) throw new IllegalStateException("server not running");
		return s;
	}

	private static ServerLevel level(Map<String, String> q) {
		String d = q.getOrDefault("dim", "overworld");
		ServerLevel l = server().getLevel(ResourceKey.create(Registries.DIMENSION, ident(d)));
		if (l == null) throw new BadRequest("no dimension " + d);
		return l;
	}

	// ---- endpoints ---------------------------------------------------------------------------------

	private JsonObject info() {
		MinecraftServer s = server();
		ServerLevel ow = s.overworld();
		JsonObject o = new JsonObject();
		o.addProperty("mod", "gmi-world");
		o.addProperty("version", GmiWorld.VERSION);
		o.addProperty("minecraft", s.getServerVersion());
		JsonArray dims = new JsonArray();
		for (ServerLevel l : s.getAllLevels()) dims.add(Json.dim(l));
		o.add("dims", dims);
		o.addProperty("seed", ow.getSeed());
		o.addProperty("game_time", ow.getGameTime());
		o.addProperty("day_time", ow.getDayTime());
		o.addProperty("raining", ow.isRaining());
		o.addProperty("thundering", ow.isThundering());
		o.addProperty("players", s.getPlayerCount());
		double[] t = GmiWorld.takeTickStats();
		JsonObject ticks = new JsonObject();
		ticks.addProperty("max_ms", Json.r(t[0])); ticks.addProperty("avg_ms", Json.r(t[1])); ticks.addProperty("count", (long) t[2]); ticks.addProperty("max_gap_ms", Json.r(t[3]));
		o.add("ticks_since_last_info", ticks);
		return o;
	}

	/** /v1/find?blocks=stone,cobblestone&x&y&z[&r=256][&max=16][&exposed=1][&loaded_only=1][&ymin][&ymax][&dim] */
	private JsonObject find(Map<String, String> q) throws Exception {
		String names = q.get("blocks");
		if (names == null || names.isBlank()) throw new BadRequest("missing blocks");
		Set<Block> want = new HashSet<>();
		for (String n : names.split(",")) {
			Identifier id = ident(n.trim());
			Optional<Block> b = BuiltInRegistries.BLOCK.getOptional(id);
			if (b.isEmpty()) throw new BadRequest("unknown block " + n);
			want.add(b.get());
		}
		int r = (int) Math.min(Math.max(lng(q, "r", 256), 1), 1024);
		int max = (int) Math.min(Math.max(lng(q, "max", 16), 1), 1000);
		ServerLevel level = GmiWorld.onServer(() -> level(q), 5000);
		Finder f = new Finder(level, want, dbl(q, "x"), dbl(q, "y"), dbl(q, "z"), r, max,
			"1".equals(q.get("exposed")) || "true".equals(q.get("exposed")),
			"1".equals(q.get("loaded_only")) || "true".equals(q.get("loaded_only")),
			(int) lng(q, "ymin", Integer.MIN_VALUE), (int) lng(q, "ymax", Integer.MAX_VALUE));
		return f.run();
	}

	private JsonArray players() {
		JsonArray out = new JsonArray();
		for (ServerPlayer p : server().getPlayerList().getPlayers()) {
			JsonObject o = Json.entity(p);
			o.addProperty("name", p.getName().getString());
			o.addProperty("pitch", Json.r(p.getXRot()));
			o.addProperty("food", p.getFoodData().getFoodLevel());
			o.addProperty("saturation", Json.r(p.getFoodData().getSaturationLevel()));
			o.addProperty("xp_level", p.experienceLevel);
			o.addProperty("gamemode", p.gameMode.getGameModeForPlayer().getName());
			o.addProperty("sleeping", p.isSleeping());
			JsonObject off = Json.item(p.getOffhandItem());
			if (off != null) o.add("offhand", off);
			JsonObject armor = new JsonObject();
			for (EquipmentSlot s : new EquipmentSlot[]{EquipmentSlot.HEAD, EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET}) {
				JsonObject it = Json.item(p.getItemBySlot(s));
				if (it != null) armor.add(s.getName(), it);
			}
			o.add("armor", armor);
			JsonArray inv = new JsonArray();
			for (int i = 0; i < p.getInventory().getContainerSize(); i++) {
				ItemStack st = p.getInventory().getItem(i);
				JsonObject it = Json.item(st);
				if (it == null) continue;
				it.addProperty("slot", i);
				inv.add(it);
			}
			o.add("inventory", inv);
			out.add(o);
		}
		return out;
	}

	/** /v1/entities[?dim][&x&y&z&r][&type=zombie,skeleton][&max=256]; no dim: every dimension */
	private JsonArray entities(Map<String, String> q) {
		boolean near = q.containsKey("x");
		double x = near ? dbl(q, "x") : 0, y = near ? dbl(q, "y") : 0, z = near ? dbl(q, "z") : 0;
		double r = near ? lng(q, "r", 128) : Double.MAX_VALUE;
		int max = (int) Math.min(lng(q, "max", 256), 5000);
		Set<String> types = new HashSet<>();
		if (q.containsKey("type")) for (String t : q.get("type").split(",")) types.add(Json.id(ident(t.trim())));
		Iterable<ServerLevel> levels = q.containsKey("dim") ? java.util.List.of(level(q)) : server().getAllLevels();
		java.util.List<Entity> all = new java.util.ArrayList<>();
		for (ServerLevel l : levels) for (Entity e : l.getAllEntities()) {
			if (!types.isEmpty() && !types.contains(Json.id(BuiltInRegistries.ENTITY_TYPE.getKey(e.getType())))) continue;
			if (near && e.position().distanceTo(new net.minecraft.world.phys.Vec3(x, y, z)) > r) continue;
			all.add(e);
		}
		if (near) all.sort(java.util.Comparator.comparingDouble(e -> e.position().distanceToSqr(x, y, z)));
		JsonArray out = new JsonArray();
		for (Entity e : all) {
			if (out.size() >= max) break;
			JsonObject o = Json.entity(e);
			if (near) o.addProperty("dist", Json.r(e.position().distanceTo(new net.minecraft.world.phys.Vec3(x, y, z))));
			out.add(o);
		}
		return out;
	}

	/** /v1/block?x&y&z[&dim]: the state and, for a chest or furnace or sign, its contents (SNBT); a saved chunk gives the kind only */
	private JsonObject block(Map<String, String> q) throws Exception {
		ServerLevel l = level(q);
		BlockPos p = BlockPos.containing(dbl(q, "x"), dbl(q, "y"), dbl(q, "z"));
		JsonObject o = GmiWorld.onServer(() -> {
			JsonObject r = new JsonObject();
			r.add("pos", Json.pos(p));
			LevelChunk c = l.getChunkSource().getChunkNow(p.getX() >> 4, p.getZ() >> 4);
			r.addProperty("loaded", c != null);
			if (c == null) return r;
			BlockState st = c.getBlockState(p);
			r.addProperty("block", Json.blockName(st));
			r.addProperty("state", Json.blockState(st));
			BlockEntity be = c.getBlockEntity(p);
			if (be != null) r.addProperty("block_entity", be.saveWithoutMetadata(l.registryAccess()).toString());
			return r;
		}, 5000);
		if (o.get("loaded").getAsBoolean()) return o;
		CompoundTag tag = Saved.read(l, new ChunkPos(p.getX() >> 4, p.getZ() >> 4));
		if (tag == null) { o.addProperty("known", false); return o; }
		Saved.Decoded d = Saved.decode(Saved.sections(tag).get(p.getY() >> 4));
		o.addProperty("block", d == null ? "air" : Json.blockName(d.at(p.getX() & 15, p.getY() & 15, p.getZ() & 15)));
		return o;
	}

	/**
	 * /v1/volume?x1&y1&z1&x2&y2&z2[&dim]: palette of states and an index per block, y then z then x.
	 * Loaded chunks give full states, saved ones the block kinds; -1 = never generated.
	 */
	private JsonObject volume(Map<String, String> q) throws Exception {
		ServerLevel l = level(q);
		int x1 = (int) Math.floor(Math.min(dbl(q, "x1"), dbl(q, "x2"))), x2 = (int) Math.floor(Math.max(dbl(q, "x1"), dbl(q, "x2")));
		int y1 = (int) Math.floor(Math.min(dbl(q, "y1"), dbl(q, "y2"))), y2 = (int) Math.floor(Math.max(dbl(q, "y1"), dbl(q, "y2")));
		int z1 = (int) Math.floor(Math.min(dbl(q, "z1"), dbl(q, "z2"))), z2 = (int) Math.floor(Math.max(dbl(q, "z1"), dbl(q, "z2")));
		int w = x2 - x1 + 1, h = y2 - y1 + 1, d = z2 - z1 + 1;
		if ((long) w * h * d > 64L * 64 * 64) throw new BadRequest("volume larger than 64x64x64");
		String[] cells = new String[w * h * d];
		Set<Long> missing = GmiWorld.onServer(() -> {
			Set<Long> miss = new HashSet<>();
			BlockPos.MutableBlockPos m = new BlockPos.MutableBlockPos();
			int i = 0;
			for (int y = y1; y <= y2; y++) for (int z = z1; z <= z2; z++) for (int x = x1; x <= x2; x++, i++) {
				LevelChunk c = l.getChunkSource().getChunkNow(x >> 4, z >> 4);
				if (c == null) { miss.add(ChunkPos.asLong(x >> 4, z >> 4)); continue; }
				cells[i] = Json.blockState(c.getBlockState(m.set(x, y, z)));
			}
			return miss;
		}, 10_000);
		for (long key : missing) {
			ChunkPos cp = new ChunkPos(key);
			CompoundTag tag = Saved.read(l, cp);
			if (tag == null) continue;
			Map<Integer, CompoundTag> secs = Saved.sections(tag);
			Map<Integer, Saved.Decoded> dec = new HashMap<>();
			int i = 0;
			for (int y = y1; y <= y2; y++) for (int z = z1; z <= z2; z++) for (int x = x1; x <= x2; x++, i++) {
				if ((x >> 4) != cp.x || (z >> 4) != cp.z) continue;
				Saved.Decoded sd = dec.computeIfAbsent(y >> 4, k -> Saved.decode(secs.get(k)));
				cells[i] = sd == null ? "air" : Json.blockName(sd.at(x & 15, y & 15, z & 15));
			}
		}
		Map<String, Integer> palette = new LinkedHashMap<>();
		JsonArray data = new JsonArray();
		for (String c : cells) data.add(c == null ? -1 : palette.computeIfAbsent(c, k -> palette.size()));
		JsonObject o = new JsonObject();
		JsonArray from = new JsonArray(); from.add(x1); from.add(y1); from.add(z1);
		JsonArray size = new JsonArray(); size.add(w); size.add(h); size.add(d);
		o.add("from", from);
		o.add("size", size);
		JsonArray pal = new JsonArray();
		palette.keySet().forEach(pal::add);
		o.add("palette", pal);
		o.add("data", data);
		return o;
	}

	/** /v1/locate?structure=village|#minecraft:village or ?biome=plains|#is_forest, &x&z[&y][&dim][&r chunks] */
	private JsonObject locate(Map<String, String> q) {
		ServerLevel l = level(q);
		BlockPos from = BlockPos.containing(dbl(q, "x"), q.containsKey("y") ? dbl(q, "y") : 64, dbl(q, "z"));
		JsonObject o = new JsonObject();
		if (q.containsKey("structure")) {
			String s = q.get("structure");
			Registry<Structure> reg = l.registryAccess().lookupOrThrow(Registries.STRUCTURE);
			HolderSet<Structure> set;
			if (s.startsWith("#")) set = reg.get(TagKey.create(Registries.STRUCTURE, ident(s.substring(1)))).map(x -> (HolderSet<Structure>) x).orElseThrow(() -> new BadRequest("no structure tag " + s));
			else set = HolderSet.direct(reg.get(ResourceKey.create(Registries.STRUCTURE, ident(s))).orElseThrow(() -> new BadRequest("no structure " + s)));
			Pair<BlockPos, Holder<Structure>> hit = l.getChunkSource().getGenerator().findNearestMapStructure(l, set, from, (int) lng(q, "r", 100), false);
			if (hit == null) { o.add("found", null); return o; }
			o.add("pos", Json.pos(hit.getFirst()));
			o.addProperty("structure", hit.getSecond().unwrapKey().map(k -> Json.id(k.identifier())).orElse(s));
			o.addProperty("dist", Json.r(Math.hypot(hit.getFirst().getX() - from.getX(), hit.getFirst().getZ() - from.getZ())));
			return o;
		}
		if (q.containsKey("biome")) {
			String s = q.get("biome");
			java.util.function.Predicate<Holder<Biome>> match;
			if (s.startsWith("#")) { TagKey<Biome> t = TagKey.create(Registries.BIOME, ident(s.substring(1))); match = h -> h.is(t); }
			else { ResourceKey<Biome> k = ResourceKey.create(Registries.BIOME, ident(s)); match = h -> h.is(k); }
			Pair<BlockPos, Holder<Biome>> hit = l.findClosestBiome3d(match, from, (int) lng(q, "r", 6400), 32, 64);
			if (hit == null) { o.add("found", null); return o; }
			o.add("pos", Json.pos(hit.getFirst()));
			o.addProperty("biome", hit.getSecond().unwrapKey().map(k -> Json.id(k.identifier())).orElse(s));
			o.addProperty("dist", Json.r(Math.hypot(hit.getFirst().getX() - from.getX(), hit.getFirst().getZ() - from.getZ())));
			return o;
		}
		throw new BadRequest("locate needs structure or biome");
	}
}
