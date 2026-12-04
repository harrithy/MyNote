'''
Author: harrio
Date: 2026-12-02 17:46:07
LastEditors: harrio
LastEditTime: 2026-12-03 16:32:32
Description: 
'''
# 类和实例

# 在python中，定义类是通过class关键字

class Student:
  def __init__(self, name, score):
    self.name = name
    self.score = score
  
  def print_score(self):
    print('%s: %s' % (self.name, self.score))
  

harrio = Student('harrio', 85)  # 创建一个实例

print(harrio)  # 输出结果为 <__main__.Student object at 0x7f8c1c2e0d30>
print(harrio.name)  # 输出结果为 harrio
print(harrio.score)  # 输出结果为 85
harrio.print_score()  # 输出结果为 harrio: 85