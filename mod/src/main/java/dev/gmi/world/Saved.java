package dev.gmi.world;

import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.nbt.Tag;
import net.minecraft.resources.Identifier;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

/** Chunks that are saved but not loaded: read through the server's async IO, decoded off the server thread. */
final class Saved {
	private Saved() {}

	private static final Map<String, Optional<BlockState>> STATES = new ConcurrentHashMap<>();

	/** the chunk's stored tag if it is fully generated, else null */
	static CompoundTag read(ServerLevel level, ChunkPos cp) {
		try {
			Optional<CompoundTag> t = level.getChunkSource().chunkMap.read(cp).get(10, TimeUnit.SECONDS);
			return t.isPresent() && t.get().getStringOr("Status", "").endsWith("full") ? t.get() : null;
		} catch (Exception e) {
			return null;
		}
	}

	/** sections by section Y */
	static Map<Integer, CompoundTag> sections(CompoundTag chunk) {
		Map<Integer, CompoundTag> byY = new HashMap<>();
		ListTag list = chunk.getList("sections").orElse(null);
		if (list != null) for (Tag t : list) if (t instanceof CompoundTag c) byY.put((int) c.getByteOr("Y", (byte) 0), c);
		return byY;
	}

	/** a block's default state from its stored name (properties are not kept: enough for kinds and openness) */
	static BlockState state(String name) {
		return STATES.computeIfAbsent(name, n -> {
			Identifier id = Identifier.tryParse(n);
			return id == null ? Optional.empty() : BuiltInRegistries.BLOCK.getOptional(id).map(Block::defaultBlockState);
		}).orElse(Blocks.AIR.defaultBlockState());
	}

	record Decoded(BlockState[] palette, int[] idx) {
		BlockState at(int x, int y, int z) { return palette[idx == null ? 0 : idx[(y << 8) | (z << 4) | x]]; }
	}

	/** one section's palette and per-block indices (y, z, x order); null if it stores no blocks */
	static Decoded decode(CompoundTag sec) {
		if (sec == null) return null;
		CompoundTag bs = sec.getCompound("block_states").orElse(null);
		if (bs == null) return null;
		ListTag pal = bs.getList("palette").orElse(null);
		if (pal == null || pal.isEmpty()) return null;
		BlockState[] states = new BlockState[pal.size()];
		for (int i = 0; i < pal.size(); i++) {
			Tag t = pal.get(i);
			states[i] = state(t instanceof CompoundTag c ? c.getStringOr("Name", "minecraft:air") : "minecraft:air");
		}
		long[] data = bs.getLongArray("data").orElse(null);
		if (data == null || states.length == 1) return new Decoded(states, null);
		int bits = Math.max(4, 32 - Integer.numberOfLeadingZeros(states.length - 1));
		int per = 64 / bits;
		long mask = (1L << bits) - 1;
		int[] idx = new int[4096];
		for (int i = 0; i < 4096; i++) {
			int li = i / per;
			if (li >= data.length) break;
			int v = (int) ((data[li] >> ((i % per) * bits)) & mask);
			idx[i] = v < states.length ? v : 0;
		}
		return new Decoded(states, idx);
	}
}
