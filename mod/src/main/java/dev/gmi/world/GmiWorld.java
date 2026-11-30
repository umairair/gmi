package dev.gmi.world;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import net.fabricmc.api.DedicatedServerModInitializer;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.server.MinecraftServer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * GMI world mod (god mode, founder direction 2026-11-30): a server-side view of the whole world for
 * GMI agents over a loopback-only HTTP API with a bearer token. It only reads; agents still act
 * through their own survival players. Config: gmi-world.json in the server directory (port, token),
 * written on first start; the adapter reads the same file.
 */
public class GmiWorld implements DedicatedServerModInitializer {
	public static final String VERSION = "0.1.0";
	public static final Logger LOG = LoggerFactory.getLogger("gmi-world");
	static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();
	static volatile MinecraftServer server;
	private Api api;

	/** server tick timing: the longest tick since the last read (to show a search doesn't stall the game) */
	private static long tickStart;
	static volatile long maxTickNanos, maxGapNanos, ticks, tickNanosTotal;

	/** {max tick, avg tick, ticks, max start-to-start gap (50 ms when nothing stalls)} since the last call, then reset */
	static synchronized double[] takeTickStats() {
		double[] r = {maxTickNanos / 1e6, ticks == 0 ? 0 : tickNanosTotal / 1e6 / ticks, ticks, maxGapNanos / 1e6};
		maxTickNanos = 0; maxGapNanos = 0; ticks = 0; tickNanosTotal = 0;
		return r;
	}

	@Override
	public void onInitializeServer() {
		Events.register();
		ServerTickEvents.START_SERVER_TICK.register(s -> {
			long now = System.nanoTime();
			synchronized (GmiWorld.class) { if (tickStart != 0 && now - tickStart > maxGapNanos) maxGapNanos = now - tickStart; }
			tickStart = now;
		});
		ServerTickEvents.END_SERVER_TICK.register(s -> {
			long d = System.nanoTime() - tickStart;
			synchronized (GmiWorld.class) { if (d > maxTickNanos) maxTickNanos = d; ticks++; tickNanosTotal += d; }
		});
		ServerLifecycleEvents.SERVER_STARTED.register(s -> {
			server = s;
			try {
				JsonObject cfg = config(Path.of("gmi-world.json"));
				api = new Api(cfg.get("port").getAsInt(), cfg.get("token").getAsString());
				api.start();
				LOG.info("GMI world API on 127.0.0.1:{}", cfg.get("port").getAsInt());
			} catch (Exception e) {
				LOG.error("GMI world API failed to start", e);
			}
		});
		ServerLifecycleEvents.SERVER_STOPPING.register(s -> { if (api != null) api.stop(); server = null; });
	}

	/** read the config, creating it (random token, default port) if it is missing */
	static JsonObject config(Path p) throws Exception {
		JsonObject cfg = Files.exists(p) ? GSON.fromJson(Files.readString(p), JsonObject.class) : new JsonObject();
		boolean changed = false;
		if (cfg == null) cfg = new JsonObject();
		if (!cfg.has("port")) { cfg.addProperty("port", 25590); changed = true; }
		if (!cfg.has("token")) {
			byte[] b = new byte[16];
			new SecureRandom().nextBytes(b);
			cfg.addProperty("token", HexFormat.of().formatHex(b));
			changed = true;
		}
		if (changed) Files.writeString(p, GSON.toJson(cfg), StandardCharsets.UTF_8);
		return cfg;
	}

	/** run on the server thread and wait (between ticks, like a command) */
	static <T> T onServer(Supplier<T> task, long timeoutMs) throws Exception {
		MinecraftServer s = server;
		if (s == null) throw new IllegalStateException("server not running");
		if (s.isSameThread()) return task.get();
		return s.submit(task).get(timeoutMs, TimeUnit.MILLISECONDS);
	}
}
