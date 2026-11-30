package dev.gmi.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.fabricmc.fabric.api.entity.event.v1.ServerEntityWorldChangeEvents;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.fabricmc.fabric.api.event.player.PlayerBlockBreakEvents;
import net.fabricmc.fabric.api.message.v1.ServerMessageEvents;
import net.fabricmc.fabric.api.networking.v1.ServerPlayConnectionEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.state.BlockState;

import java.util.ArrayDeque;

/** What just happened in the world: a ring buffer of events with sequence numbers, read with /v1/events?since=N. */
public final class Events {
	private static final int CAP = 8192;
	private static final ArrayDeque<JsonObject> ring = new ArrayDeque<>();
	private static long seq = 0;

	private Events() {}

	static void register() {
		PlayerBlockBreakEvents.AFTER.register((level, player, pos, state, be) -> {
			JsonObject e = base("block_break", level);
			e.addProperty("player", player.getName().getString());
			e.addProperty("block", Json.blockName(state));
			e.add("pos", Json.pos(pos));
			push(e);
		});
		ServerLivingEntityEvents.AFTER_DEATH.register((entity, source) -> {
			JsonObject e = base("death", entity.level());
			e.add("entity", Json.entityRef(entity));
			e.add("pos", Json.vec(entity.position()));
			e.addProperty("cause", source.getMsgId());
			Entity killer = source.getEntity();
			if (killer != null) e.add("killer", Json.entityRef(killer));
			push(e);
		});
		ServerPlayConnectionEvents.JOIN.register((handler, sender, server) -> {
			JsonObject e = base("join", handler.getPlayer().level());
			e.addProperty("player", handler.getPlayer().getName().getString());
			e.add("pos", Json.vec(handler.getPlayer().position()));
			push(e);
		});
		ServerPlayConnectionEvents.DISCONNECT.register((handler, server) -> {
			JsonObject e = base("leave", handler.getPlayer().level());
			e.addProperty("player", handler.getPlayer().getName().getString());
			push(e);
		});
		ServerMessageEvents.CHAT_MESSAGE.register((message, sender, params) -> {
			JsonObject e = base("chat", sender.level());
			e.addProperty("player", sender.getName().getString());
			e.addProperty("text", message.signedContent());
			push(e);
		});
		ServerEntityWorldChangeEvents.AFTER_PLAYER_CHANGE_WORLD.register((player, origin, destination) -> {
			JsonObject e = base("dimension", destination);
			e.addProperty("player", player.getName().getString());
			e.addProperty("from", Json.dim(origin));
			e.addProperty("to", Json.dim(destination));
			push(e);
		});
	}

	/** a player placed a block (BlockItemMixin) */
	public static void placed(Level level, Player player, BlockPos pos, BlockState state) {
		JsonObject e = base("block_place", level);
		e.addProperty("player", player == null ? null : player.getName().getString());
		e.addProperty("block", Json.blockName(state));
		e.add("pos", Json.pos(pos));
		push(e);
	}

	private static JsonObject base(String type, Level level) {
		JsonObject e = new JsonObject();
		e.addProperty("type", type);
		e.addProperty("dim", Json.dim(level));
		e.addProperty("tick", level.getGameTime());
		e.addProperty("ms", System.currentTimeMillis());
		return e;
	}

	private static synchronized void push(JsonObject e) {
		e.addProperty("seq", ++seq);
		ring.addLast(e);
		while (ring.size() > CAP) ring.removeFirst();
	}

	/** events after `since`, at most `max`; `next` is the seq to ask from next time */
	static synchronized JsonObject since(long since, int max) {
		JsonArray out = new JsonArray();
		for (JsonObject e : ring) {
			if (e.get("seq").getAsLong() <= since) continue;
			out.add(e);
			if (out.size() >= max) break;
		}
		JsonObject r = new JsonObject();
		long last = out.isEmpty() ? Math.max(since, seq) : out.get(out.size() - 1).getAsJsonObject().get("seq").getAsLong();
		r.addProperty("next", last);
		r.addProperty("latest", seq);
		// the oldest kept: a reader that fell further behind than this missed some
		r.addProperty("oldest", ring.isEmpty() ? seq : ring.peekFirst().get("seq").getAsLong());
		r.add("events", out);
		return r;
	}
}
