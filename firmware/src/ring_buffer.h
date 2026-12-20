// Fixed-size queue used to keep readings and events while WiFi is down.
// When it is full, the oldest item is dropped so the newest data is kept.
#pragma once
#include <cstddef>

template <typename T, size_t N>
class RingBuffer {
 public:
  void push(const T& item) {
    if (count_ == N) {  // full: drop the oldest
      head_ = (head_ + 1) % N;
      count_--;
      dropped_++;
    }
    buf_[(head_ + count_) % N] = item;
    count_++;
  }
  // i = 0 is the oldest item
  const T& at(size_t i) const { return buf_[(head_ + i) % N]; }
  void popFront(size_t n) {
    if (n > count_) n = count_;
    head_ = (head_ + n) % N;
    count_ -= n;
  }
  size_t size() const { return count_; }
  bool empty() const { return count_ == 0; }
  size_t dropped() const { return dropped_; }
  static constexpr size_t capacity() { return N; }

 private:
  T buf_[N];
  size_t head_ = 0;
  size_t count_ = 0;
  size_t dropped_ = 0;
};
